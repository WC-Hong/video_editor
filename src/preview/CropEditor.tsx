import { Box, Crop, Side, dragCrop } from "../shape/shape";
import { startPointerDrag } from "../ui/pointerDrag";
import { Handle, intoView } from "./PreviewEditor";
import { PreviewView } from "./usePreviewArea";

const GRIPS: { grip: Side; cursor: string }[] = [
  { grip: { x: 0, y: -1 }, cursor: "ns-resize" },
  { grip: { x: 1, y: 0 }, cursor: "ew-resize" },
  { grip: { x: 0, y: 1 }, cursor: "ns-resize" },
  { grip: { x: -1, y: 0 }, cursor: "ew-resize" },
  { grip: { x: -1, y: -1 }, cursor: "nwse-resize" },
  { grip: { x: 1, y: -1 }, cursor: "nesw-resize" },
  { grip: { x: 1, y: 1 }, cursor: "nwse-resize" },
  { grip: { x: -1, y: 1 }, cursor: "nesw-resize" },
];

interface Props {
  view: PreviewView;
  /** 完整畫面在影片裡的範圍 */
  picture: Box;
  /** 保留的矩形，以看到的完整畫面為 1 */
  crop: Crop;
  onChange: (crop: Crop) => void;
}

/** 疊在影片上面的裁切框：框外變暗，可以拖動四角、四邊和整個框。 */
export function CropEditor({ view, picture, crop, onChange }: Props) {
  const { unit, center } = view;
  const full = {
    x: center.x + (picture.x - picture.width / 2) * unit,
    y: center.y + (picture.y - picture.height / 2) * unit,
    width: picture.width * unit,
    height: picture.height * unit,
  };
  const kept = {
    x: full.x + crop.x * full.width,
    y: full.y + crop.y * full.height,
    width: crop.width * full.width,
    height: crop.height * full.height,
  };

  const drag = (e: React.PointerEvent, grip: Side) => {
    const [startX, startY] = [e.clientX, e.clientY];
    startPointerDrag(e, {
      onMove: (ev) =>
        onChange(dragCrop(crop, grip, { x: (ev.clientX - startX) / full.width, y: (ev.clientY - startY) / full.height })),
    });
  };

  // 按在畫面裡都是裁切。畫面外面不擋住下面的 PreviewEditor，那一下點擊才會照常作用
  return (
    <svg onPointerDown={(e) => e.stopPropagation()}>
      <rect data-crop="" className="crop-picture" {...full} />
      <path className="crop-shade" fillRule="evenodd" d={rectPath(full) + rectPath(kept)} />
      <g data-crop="">
        <rect className="crop-frame" {...kept} onPointerDown={(e) => drag(e, { x: 0, y: 0 })} />
        {[1 / 3, 2 / 3].map((t) => (
          <path
            key={t}
            className="crop-thirds"
            d={
              `M${kept.x + kept.width * t} ${kept.y}v${kept.height}` +
              `M${kept.x} ${kept.y + kept.height * t}h${kept.width}`
            }
          />
        ))}
        {GRIPS.map(({ grip, cursor }) => {
          const x = kept.x + ((grip.x + 1) / 2) * kept.width;
          const y = kept.y + ((grip.y + 1) / 2) * kept.height;
          const edge =
            grip.x === 0
              ? { x1: kept.x, x2: kept.x + kept.width, y1: y, y2: y }
              : { x1: x, x2: x, y1: kept.y, y2: kept.y + kept.height };
          return (
            <g key={`${grip.x},${grip.y}`}>
              {/* 整條邊都可以拖 */}
              {(grip.x === 0 || grip.y === 0) && (
                <line className="crop-edge" style={{ cursor }} {...edge} onPointerDown={(e) => drag(e, grip)} />
              )}
              <Handle at={intoView({ x, y }, view)} cursor={cursor} onPointerDown={(e) => drag(e, grip)} />
            </g>
          );
        })}
      </g>
    </svg>
  );
}

function rectPath({ x, y, width, height }: { x: number; y: number; width: number; height: number }): string {
  return `M${x} ${y}h${width}v${height}h${-width}z`;
}
