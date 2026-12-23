import { useMemo } from 'react';
import { Group, Image as KonvaImage, Layer, Path, Shape, Stage } from 'react-konva';
import { raterStyle } from '../utils/consensus';
import { useHtmlImage } from './useHtmlImage';

function createHatchPatternCanvas() {
  if (typeof document === 'undefined') return null;
  const p = document.createElement('canvas');
  p.width = 12;
  p.height = 12;
  const pctx = p.getContext('2d');
  if (!pctx) return null;
  pctx.strokeStyle = '#FACC15';
  pctx.lineWidth = 2.5;
  pctx.beginPath();
  pctx.moveTo(0, 12);
  pctx.lineTo(12, 0);
  pctx.moveTo(-6, 6);
  pctx.lineTo(6, -6);
  pctx.moveTo(6, 18);
  pctx.lineTo(18, 6);
  pctx.stroke();
  return p;
}

function createOverlapPatternCanvas() {
  if (typeof document === 'undefined') return null;
  const p = document.createElement('canvas');
  p.width = 10;
  p.height = 10;
  const pctx = p.getContext('2d');
  if (!pctx) return null;
  // High-contrast cross-hatch to distinguish multi-label overlap / vote ties
  pctx.strokeStyle = 'rgba(0, 0, 0, 0.72)';
  pctx.lineWidth = 2.6;
  pctx.beginPath();
  pctx.moveTo(0, 0);
  pctx.lineTo(10, 10);
  pctx.moveTo(-5, 5);
  pctx.lineTo(5, 15);
  pctx.moveTo(5, -5);
  pctx.lineTo(15, 5);
  pctx.stroke();

  pctx.strokeStyle = '#FFFFFF';
  pctx.lineWidth = 1.4;
  pctx.beginPath();
  pctx.moveTo(0, 10);
  pctx.lineTo(10, 0);
  pctx.moveTo(-5, 5);
  pctx.lineTo(5, -5);
  pctx.moveTo(5, 15);
  pctx.lineTo(15, 5);
  pctx.stroke();
  return p;
}

export default function KonvaReviewStage({
  stageWidth,
  stageHeight,
  view,
  imageUrl,
  width,
  height,
  mode,
  layers,
  fillOpacity,
  showHatching,
  isolatedData,
  raters,
  hoveredRaterId,
  onHoverRater,
  tool
}) {
  const baseImage = useHtmlImage(imageUrl);
  const hatchPattern = useMemo(() => createHatchPatternCanvas(), []);
  const overlapPattern = useMemo(() => createOverlapPatternCanvas(), []);

  const raterIndexMap = useMemo(() => {
    const map = new Map();
    raters.forEach((r, idx) => map.set(r.userId, idx));
    return map;
  }, [raters]);

  if (stageWidth <= 0 || stageHeight <= 0 || width <= 0 || height <= 0) {
    return null;
  }

  const isAnyHovered = hoveredRaterId !== null;

  return (
    <Stage
      width={stageWidth}
      height={stageHeight}
      listening={mode === 'isolated' && tool !== 'pan'}
    >
      {/* Layer 1: Base image & Mode 3 consensus bitmap */}
      <Layer
        x={view.x}
        y={view.y}
        scaleX={view.scale}
        scaleY={view.scale}
        listening={false}
        imageSmoothingEnabled={view.scale < 1}
      >
        {baseImage && <KonvaImage image={baseImage} x={0} y={0} width={width} height={height} />}
      </Layer>

      {mode === 'consensus' && layers?.fillBitmap && (
        <Layer
          x={view.x}
          y={view.y}
          scaleX={view.scale}
          scaleY={view.scale}
          opacity={fillOpacity}
          listening={false}
          imageSmoothingEnabled={false}
        >
          <KonvaImage image={layers.fillBitmap} x={0} y={0} width={width} height={height} />
        </Layer>
      )}

      {/* Screen-space hatching masked to conflict bitmap */}
      {mode === 'consensus' && layers?.conflictBitmap && showHatching && hatchPattern && (
        <Layer listening={false}>
          <Shape
            sceneFunc={(context) => {
              const pat = context._context.createPattern(hatchPattern, 'repeat');
              if (!pat) return;
              const rawCtx = context._context;
              rawCtx.save();
              rawCtx.fillStyle = pat;
              rawCtx.fillRect(0, 0, stageWidth, stageHeight);
              rawCtx.globalCompositeOperation = 'destination-in';
              rawCtx.transform(view.scale, 0, 0, view.scale, view.x, view.y);
              rawCtx.imageSmoothingEnabled = false;
              rawCtx.drawImage(layers.conflictBitmap, 0, 0, width, height);
              rawCtx.restore();
            }}
          />
        </Layer>
      )}

      {/* Always highlight multi-label overlap / tie pixels with cross-hatch in "All labels" consensus view */}
      {mode === 'consensus' && layers?.overlapBitmap && overlapPattern && (
        <Layer listening={false}>
          <Shape
            sceneFunc={(context) => {
              const pat = context._context.createPattern(overlapPattern, 'repeat');
              if (!pat) return;
              const rawCtx = context._context;
              rawCtx.save();
              rawCtx.fillStyle = pat;
              rawCtx.fillRect(0, 0, stageWidth, stageHeight);
              rawCtx.globalCompositeOperation = 'destination-in';
              rawCtx.transform(view.scale, 0, 0, view.scale, view.x, view.y);
              rawCtx.imageSmoothingEnabled = false;
              rawCtx.drawImage(layers.overlapBitmap, 0, 0, width, height);
              rawCtx.restore();
            }}
          />
        </Layer>
      )}

      {/* Mode 2: Isolated rater vector contours + majority contour */}
      {mode === 'isolated' && isolatedData && (
        <Layer
          x={view.x}
          y={view.y}
          scaleX={view.scale}
          scaleY={view.scale}
        >
          {isolatedData.contours.map((item) => {
            const rIdx = raterIndexMap.get(item.userId) ?? 0;
            const st = raterStyle(rIdx);
            const isHovered = hoveredRaterId === item.userId;
            const dash = st.dash
              ? st.dash.trim().split(/\s+/).map(Number).filter((n) => Number.isFinite(n) && n > 0)
              : undefined;
            return (
              <Path
                key={item.userId}
                data={item.path}
                stroke={st.color}
                strokeWidth={isHovered ? 3.5 : 2}
                strokeScaleEnabled={false}
                dash={dash}
                opacity={isAnyHovered ? (isHovered ? 1 : 0.25) : 0.9}
                hitStrokeWidth={12}
                onMouseEnter={() => onHoverRater?.(item.userId)}
                onMouseLeave={() => onHoverRater?.(null)}
              />
            );
          })}
          {isolatedData.majorityPath && (
            <Group listening={false}>
              <Path
                data={isolatedData.majorityPath}
                stroke="#000000"
                strokeWidth={3.5}
                strokeScaleEnabled={false}
                opacity={0.8}
              />
              <Path
                data={isolatedData.majorityPath}
                stroke="#FFFFFF"
                strokeWidth={1.8}
                strokeScaleEnabled={false}
                dash={[6, 4]}
              />
            </Group>
          )}
        </Layer>
      )}
    </Stage>
  );
}
