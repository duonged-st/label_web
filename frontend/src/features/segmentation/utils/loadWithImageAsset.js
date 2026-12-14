function createAbortError() {
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

/**
 * Coordinates fetching annotation metadata alongside an acquired image blob asset so
 * any acquired blob handle is deterministically released if either step fails,
 * aborts, or settles out of order.
 */
export async function loadWithImageAsset({ loadMetadata, acquireAsset, signal }) {
  if (signal?.aborted) {
    throw createAbortError();
  }

  const internalController = new AbortController();
  const forwardAbort = () => internalController.abort();
  signal?.addEventListener('abort', forwardAbort, { once: true });

  let acquiredAsset = null;
  let released = false;
  const releaseAsset = () => {
    if (released) return;
    released = true;
    acquiredAsset?.release?.();
    acquiredAsset = null;
  };

  const assetPromise = Promise.resolve()
    .then(() => acquireAsset(internalController.signal))
    .then((asset) => {
      acquiredAsset = asset;
      if (internalController.signal.aborted || signal?.aborted) {
        releaseAsset();
      }
      return asset;
    });

  const metadataPromise = Promise.resolve().then(() => loadMetadata(internalController.signal));

  try {
    const [metadata, asset] = await Promise.all([metadataPromise, assetPromise]);
    if (internalController.signal.aborted || signal?.aborted) {
      releaseAsset();
      throw createAbortError();
    }
    return { metadata, asset, releaseAsset };
  } catch (error) {
    internalController.abort();
    await assetPromise.then(
      () => releaseAsset(),
      () => {}
    );
    releaseAsset();
    throw error;
  } finally {
    signal?.removeEventListener('abort', forwardAbort);
  }
}
