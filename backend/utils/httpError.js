function createHttpError(status, message, extra = null) {
  const err = Object.assign(new Error(message), { status });
  if (extra) Object.assign(err, extra);
  return err;
}

function throwHttpError(status, message, extra = null) {
  throw createHttpError(status, message, extra);
}

module.exports = { createHttpError, throwHttpError };
