import { memo, useCallback, useMemo } from 'react';
import { Circle, Ellipse, Group, Image as KonvaImage, Layer, Line, Rect, Stage } from 'react-konva';
import { isMask } from '../utils/segmentation';
import { drawStrokeToCanvasContext, needsOffscreenMaskCanvas, renderMaskOutline, renderRegionMaskToCanvas } from './konvaRegionRenderer';
import { useHtmlImage } from './useHtmlImage';

const KonvaRegionShape = memo(function KonvaRegionShape({ region, color, opacity, width, height, scale, selected, selectedCanvas }) {
  const useOffscreen = needsOffscreenMaskCanvas(region);
  const offscreenCanvas = useMemo(
    () => selectedCanvas || (useOffscreen ? renderRegionMaskToCanvas(region, color, width, height) : null),
    [selectedCanvas, useOffscreen, region, color, width, height]
  );

  if (region.box) {
    const box = region.box;
    const strokeWidth = (selected ? 3 : 2) / scale;
    const dash = [7 / scale, 5 / scale];
    return region.type === 'box' ? (
      <Rect
        x={box.x}
        y={box.y}
        width={box.width}
        height={box.height}
        stroke={color}
        strokeWidth={strokeWidth}
        dash={dash}
      />
    ) : (
      <Ellipse
        x={box.x + box.width / 2}
        y={box.y + box.height / 2}
        radiusX={box.width / 2}
        radiusY={box.height / 2}
        stroke={color}
        strokeWidth={strokeWidth}
        dash={dash}
      />
    );
  }

  if (useOffscreen) {
    return (
      <Group opacity={opacity / 100}>
        {offscreenCanvas && (
          <KonvaImage image={offscreenCanvas} x={0} y={0} width={width} height={height} />
        )}
      </Group>
    );
  }

  const baseBox = region.baseShape?.box;
  return (
    <Group opacity={opacity / 100}>
      {region.baseShape?.type === 'box' && baseBox && (
        <Rect x={baseBox.x} y={baseBox.y} width={baseBox.width} height={baseBox.height} fill={color} />
      )}
      {region.baseShape?.type === 'ellipse' && baseBox && (
        <Ellipse
          x={baseBox.x + baseBox.width / 2}
          y={baseBox.y + baseBox.height / 2}
          radiusX={baseBox.width / 2}
          radiusY={baseBox.height / 2}
          fill={color}
        />
      )}
      {(region.strokes || []).map((stroke, idx) => (
        stroke.points.length === 1 ? (
          <Circle key={idx} x={stroke.points[0].x} y={stroke.points[0].y} radius={stroke.size / 2} fill={color} />
        ) : (
          <Line
            key={idx}
            points={stroke.points.flatMap((p) => [p.x, p.y])}
            stroke={color}
            strokeWidth={stroke.size}
            lineCap="round"
            lineJoin="round"
          />
        )
      ))}
    </Group>
  );
});

export default function KonvaSegmentationStage({
  stageWidth,
  stageHeight,
  view,
  imageUrl,
  photoFilter,
  width,
  height,
  baseMaskOverlayUrl,
  shownBaseErase,
  masksVisible,
  opacity,
  shown,
  classes,
  selectedId,
  sam,
  tool,
  selected,
  handlePoints,
  polygon,
  activeClassId,
  cursor
  , brushSize
}) {
  const baseImage = useHtmlImage(imageUrl);
  // Filter only the displayed photo. Masks, hit testing, exports and SAM use original data.
  const setPhotoLayer = useCallback(layer => {
    if (layer) layer.getNativeCanvasElement().style.filter = photoFilter || 'none';
  }, [photoFilter]);
  const baseMaskImage = useHtmlImage(baseMaskOverlayUrl);
  const colorFor = (id) => classes.find((item) => item.id === id)?.color || '#6b7280';
  const outlineRegion = !sam && masksVisible && opacity > 0 && selected?.visible && isMask(selected) ? selected : null;
  const outlineColor = outlineRegion && colorFor(outlineRegion.classId);
  const selectedCanvas = useMemo(
    () => needsOffscreenMaskCanvas(outlineRegion)
      ? renderRegionMaskToCanvas(outlineRegion, outlineColor, width, height)
      : null,
    [outlineRegion, outlineColor, width, height]
  );
  const outline = useMemo(
    () => outlineRegion && stageWidth > 0 && stageHeight > 0
      ? renderMaskOutline({ region: outlineRegion, color: outlineColor, view, stageWidth, stageHeight, width, height, selectedCanvas })
      : null,
    [outlineRegion, outlineColor, view, stageWidth, stageHeight, width, height, selectedCanvas]
  );

  const baseMaskCanvas = useMemo(() => {
    if (!baseMaskImage || !width || !height || typeof document === 'undefined') return null;
    if (!shownBaseErase.length) return baseMaskImage;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return baseMaskImage;
    ctx.drawImage(baseMaskImage, 0, 0, width, height);
    for (const stroke of shownBaseErase) {
      drawStrokeToCanvasContext(ctx, { ...stroke, mode: 'erase' }, '#000000');
    }
    return canvas;
  }, [baseMaskImage, shownBaseErase, width, height]);

  const visibleRegions = useMemo(
    () => shown.filter((region) => region.visible && (!isMask(region) || masksVisible)),
    [shown, masksVisible]
  );

  if (stageWidth <= 0 || stageHeight <= 0 || width <= 0 || height <= 0) {
    return null;
  }

  return (
    <Stage
      width={stageWidth}
      height={stageHeight}
      x={view.x}
      y={view.y}
      scaleX={view.scale}
      scaleY={view.scale}
      listening={false}
    >
      <Layer ref={setPhotoLayer} listening={false} imageSmoothingEnabled={view.scale < 1}>
        {baseImage && <KonvaImage image={baseImage} x={0} y={0} width={width} height={height} />}
      </Layer>

      {baseMaskOverlayUrl && masksVisible && baseMaskCanvas && (
        <Layer listening={false} imageSmoothingEnabled={false} opacity={opacity / 100}>
          <KonvaImage image={baseMaskCanvas} x={0} y={0} width={width} height={height} />
        </Layer>
      )}

      <Layer listening={false} imageSmoothingEnabled={false}>
        {visibleRegions.map((region) => (
          <KonvaRegionShape
            key={region.id}
            region={region}
            color={colorFor(region.classId)}
            opacity={opacity}
            width={width}
            height={height}
            scale={view.scale}
            selected={selectedId === region.id}
            selectedCanvas={region === outlineRegion ? selectedCanvas : null}
          />
        ))}
        {outline && (
          <KonvaImage image={outline} x={-view.x / view.scale} y={-view.y / view.scale}
            scaleX={1 / view.scale} scaleY={1 / view.scale} />
        )}
        {sam && (
          <Group>
            <Rect
              x={sam.box.x}
              y={sam.box.y}
              width={sam.box.width}
              height={sam.box.height}
              stroke={colorFor(sam.classId)}
              strokeWidth={2 / view.scale}
              dash={[7 / view.scale, 5 / view.scale]}
            />
            {sam.region && (
              <KonvaRegionShape
                region={sam.region}
                color={colorFor(sam.classId)}
                opacity={opacity}
                width={width}
                height={height}
                scale={view.scale}
                selected={false}
              />
            )}
          </Group>
        )}
      </Layer>

      <Layer listening={false}>
        {!sam && tool === 'select' && selected?.visible && (!isMask(selected) || masksVisible) && (
          <Group>
            {handlePoints.map((point, index) => point && (
              <Circle
                key={index}
                x={point.x}
                y={point.y}
                radius={5 / view.scale}
                fill="#ffffff"
                stroke={colorFor(selected.classId)}
                strokeWidth={2 / view.scale}
              />
            ))}
          </Group>
        )}
        {polygon.length > 0 && (
          <Group>
            <Line
              points={polygon.flatMap((p) => [p.x, p.y])}
              stroke={colorFor(activeClassId)}
              strokeWidth={2 / view.scale}
            />
            {polygon.map((point, index) => (
              <Circle
                key={index}
                x={point.x}
                y={point.y}
                radius={(index ? 3 : 6) / view.scale}
                fill={colorFor(activeClassId)}
              />
            ))}
          </Group>
        )}
        {!sam && cursor && tool === 'brush' && (
          <Circle
            x={cursor.x}
            y={cursor.y}
            radius={brushSize / 2}
            stroke={colorFor(selected && isMask(selected) ? selected.classId : activeClassId)}
            strokeWidth={1.5 / view.scale}
          />
        )}
        {!sam && cursor && tool === 'eraser' && (
          <Group>
            <Circle
              x={cursor.x}
              y={cursor.y}
              radius={brushSize / 2}
              stroke="rgba(15, 23, 42, 0.85)"
              strokeWidth={3 / view.scale}
            />
            <Circle
              x={cursor.x}
              y={cursor.y}
              radius={brushSize / 2}
              stroke="#ffffff"
              strokeWidth={1.5 / view.scale}
            />
          </Group>
        )}
      </Layer>
    </Stage>
  );
}
