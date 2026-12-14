import { useEffect, useRef, useState } from 'react';
import { downloadBlob } from '../../../utils/api';
import { toast } from '../../../utils/toast';

export function usePersonalSegmentationExport({ documentRef, classes, baseFilename, noDraftGesture, setError, setStatus }) {
  const [exporting, setExporting] = useState(false);
  const worker = useRef(null);

  useEffect(() => () => {
    worker.current?.terminate();
    worker.current = null;
  }, []);

  const exportJson = () => {
    const document = documentRef.current;
    if (!document || !noDraftGesture()) return;
    const { dirty, ...data } = document;
    delete data.review;
    const payload = {
      ...data,
      classes,
      exportedAt: new Date().toISOString(),
      unsavedDraft: dirty,
      coordinateSystem: {
        width: document.width,
        height: document.height,
        origin: 'top-left',
        units: 'image-pixels',
        pixelSampling: 'pixel-centres'
      },
      mask: {
        format: 'PNG',
        bitDepth: 16,
        colorType: 'grayscale',
        fileSuffix: '_mask_ids_16bit.png',
        background: 0,
        pixelValue: 'classId',
        overlap: 'last-region-wins',
        includedTypes: ['polygon', 'brush'],
        visibilityAffectsExport: false
      },
      preview: {
        format: 'PNG',
        bitDepth: 8,
        colorType: 'rgb',
        fileSuffix: '_mask_mau.png',
        pixelValue: 'labelColor',
        trainingMask: false
      },
      roiTypes: ['box', 'ellipse']
    };
    downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), `${baseFilename}_annotations.json`);
    setStatus('Đã xuất JSON gồm nhãn, mask, ROI và tọa độ ảnh gốc.');
    toast.success(`Đã xuất ${baseFilename}_annotations.json`);
  };

  const exportMask = async (mode = 'preview') => {
    const document = documentRef.current;
    if (!document || !noDraftGesture()) return;
    setExporting(true);
    setError('');
    try {
      const result = await new Promise((resolve, reject) => {
        const instance = new Worker(new URL('../workers/segmentationExport.js', import.meta.url), { type: 'module' });
        worker.current = instance;
        instance.onmessage = ({ data }) => (data.error ? reject(new Error(data.error)) : resolve(data));
        instance.onerror = () => reject(new Error('Không xuất được PNG mask. Hãy thử lại hoặc dùng ảnh nhỏ hơn.'));
        instance.postMessage({ regions: document.regions, width: document.width, height: document.height, mode, classes });
      });
      downloadBlob(result.blob, `${baseFilename}_${mode === 'preview' ? 'mask_mau' : 'mask_ids_16bit'}.png`);
      const exportMsg = result.empty
        ? 'Đã xuất mask trống (mọi pixel = 0). Hãy tô Brush/Polygon hoặc chuyển ROI thành mask nếu cần vùng gán nhãn.'
        : mode === 'preview'
          ? `Đã xuất ảnh PNG màu ${document.width}×${document.height}. Mở tệp ${baseFilename}_mask_mau.png để xem các vùng.`
          : `Đã xuất dữ liệu ID lớp 16-bit ${document.width}×${document.height} cho huấn luyện. Để xem vùng có màu, chọn PNG màu.`;
      setStatus(exportMsg);
      toast.success(result.empty ? 'Đã xuất PNG trống.' : `Đã xuất PNG ${mode === 'preview' ? 'màu' : '16-bit'} thành công!`);
    } catch (failure) {
      setError(failure.message);
      toast.error(failure.message);
    } finally {
      worker.current?.terminate();
      worker.current = null;
      setExporting(false);
    }
  };

  return { exporting, exportJson, exportMask };
}
