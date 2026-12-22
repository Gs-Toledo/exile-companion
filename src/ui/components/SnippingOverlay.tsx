import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { Crop, Maximize2, X } from 'lucide-react';
import type { CapturedImage, CaptureRect } from '../../domain/ports';

export interface SnippingOverlayProps {
  backdrop: CapturedImage | null;
  onCaptureFullScreen: () => void;
  onCaptureRegion: (rect: CaptureRect) => void;
  onClose: () => void;
}

interface Point {
  x: number;
  y: number;
}

export function SnippingOverlay({
  backdrop,
  onCaptureFullScreen,
  onCaptureRegion,
  onClose,
}: SnippingOverlayProps) {
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const [dragStart, setDragStart] = useState<Point | null>(null);
  const [dragCurrent, setDragCurrent] = useState<Point | null>(null);
  const [rectInput, setRectInput] = useState<CaptureRect>({
    x: 0,
    y: 0,
    width: 640,
    height: 360,
  });

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [onClose]);

  const selectionBox =
    dragStart && dragCurrent
      ? {
          left: Math.min(dragStart.x, dragCurrent.x),
          top: Math.min(dragStart.y, dragCurrent.y),
          width: Math.abs(dragCurrent.x - dragStart.x),
          height: Math.abs(dragCurrent.y - dragStart.y),
        }
      : null;

  const toLocalPoint = (event: MouseEvent<HTMLDivElement>): Point => {
    const bounds = surfaceRef.current?.getBoundingClientRect();
    if (!bounds) {
      return { x: event.clientX, y: event.clientY };
    }
    return {
      x: Math.max(0, Math.min(bounds.width, event.clientX - bounds.left)),
      y: Math.max(0, Math.min(bounds.height, event.clientY - bounds.top)),
    };
  };

  const handleMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    const point = toLocalPoint(event);
    setDragStart(point);
    setDragCurrent(point);
  };

  const handleMouseMove = (event: MouseEvent<HTMLDivElement>) => {
    if (!dragStart) {
      return;
    }
    setDragCurrent(toLocalPoint(event));
  };

  const handleMouseUp = () => {
    if (!dragStart || !dragCurrent) {
      return;
    }
    const bounds = surfaceRef.current?.getBoundingClientRect();
    const rawLeft = Math.min(dragStart.x, dragCurrent.x);
    const rawTop = Math.min(dragStart.y, dragCurrent.y);
    const rawWidth = Math.abs(dragCurrent.x - dragStart.x);
    const rawHeight = Math.abs(dragCurrent.y - dragStart.y);

    setDragStart(null);
    setDragCurrent(null);

    if (rawWidth < 10 || rawHeight < 10 || !bounds || bounds.width === 0 || bounds.height === 0) {
      return;
    }

    const scaleX = backdrop ? backdrop.width / bounds.width : 1;
    const scaleY = backdrop ? backdrop.height / bounds.height : 1;

    const scaledRect: CaptureRect = {
      x: Math.round(rawLeft * scaleX),
      y: Math.round(rawTop * scaleY),
      width: Math.round(rawWidth * scaleX),
      height: Math.round(rawHeight * scaleY),
    };
    setRectInput(scaledRect);
    onCaptureRegion(scaledRect);
  };

  const handleRegionSubmit = () => {
    if (rectInput.width <= 0 || rectInput.height <= 0) {
      return;
    }
    onCaptureRegion(rectInput);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Captura de tela"
      className="fixed inset-0 z-50 flex flex-col justify-between bg-obsidian-950/95 p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-obsidian-700 bg-obsidian-900/95 px-3 py-2">
        <div className="flex items-center gap-2 text-xs text-parchment">
          <Crop className="h-4 w-4 text-amber-gold" aria-hidden="true" />
          <span>Arraste para selecionar uma região ou capture a tela inteira</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onCaptureFullScreen}
            className="inline-flex items-center gap-1.5 rounded bg-amber-gold px-2.5 py-1 text-xs font-semibold text-obsidian-950 hover:bg-amber-gold-hover"
          >
            <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Capturar Tela Inteira</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cancelar captura"
            className="inline-flex items-center gap-1 rounded border border-obsidian-700 bg-obsidian-850 px-2 py-1 text-xs text-ash hover:text-parchment"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Cancelar</span>
          </button>
        </div>
      </div>

      <div
        ref={surfaceRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        className="relative my-3 min-h-[180px] flex-1 cursor-crosshair overflow-hidden rounded-md border border-obsidian-700 bg-obsidian-900 select-none"
      >
        {backdrop ? (
          <img
            src={`data:${backdrop.mimeType};base64,${backdrop.dataBase64}`}
            alt="Prévia da tela capturada"
            draggable={false}
            className="h-full w-full object-fill opacity-75"
          />
        ) : (
          <div className="flex h-full items-center justify-center p-4 text-center text-xs text-ash">
            Clique e arraste aqui para definir a região de captura ou use as coordenadas abaixo.
          </div>
        )}

        {selectionBox && (
          <div
            style={{
              left: `${selectionBox.left}px`,
              top: `${selectionBox.top}px`,
              width: `${selectionBox.width}px`,
              height: `${selectionBox.height}px`,
            }}
            className="pointer-events-none absolute border-2 border-dashed border-amber-gold bg-amber-gold/15"
          />
        )}
      </div>

      <div className="flex flex-wrap items-end gap-2 rounded-md border border-obsidian-700 bg-obsidian-900/95 px-3 py-2 text-xs">
        <label className="flex flex-col gap-0.5 text-[11px] text-ash">
          X
          <input
            type="number"
            min={0}
            value={rectInput.x}
            onChange={(event) =>
              setRectInput((prev) => ({ ...prev, x: Math.max(0, Number(event.target.value) || 0) }))
            }
            className="w-16 rounded border border-obsidian-700 bg-obsidian-850 px-1.5 py-1 text-xs text-parchment"
          />
        </label>
        <label className="flex flex-col gap-0.5 text-[11px] text-ash">
          Y
          <input
            type="number"
            min={0}
            value={rectInput.y}
            onChange={(event) =>
              setRectInput((prev) => ({ ...prev, y: Math.max(0, Number(event.target.value) || 0) }))
            }
            className="w-16 rounded border border-obsidian-700 bg-obsidian-850 px-1.5 py-1 text-xs text-parchment"
          />
        </label>
        <label className="flex flex-col gap-0.5 text-[11px] text-ash">
          Largura
          <input
            type="number"
            min={1}
            value={rectInput.width}
            onChange={(event) =>
              setRectInput((prev) => ({
                ...prev,
                width: Math.max(1, Number(event.target.value) || 1),
              }))
            }
            className="w-20 rounded border border-obsidian-700 bg-obsidian-850 px-1.5 py-1 text-xs text-parchment"
          />
        </label>
        <label className="flex flex-col gap-0.5 text-[11px] text-ash">
          Altura
          <input
            type="number"
            min={1}
            value={rectInput.height}
            onChange={(event) =>
              setRectInput((prev) => ({
                ...prev,
                height: Math.max(1, Number(event.target.value) || 1),
              }))
            }
            className="w-20 rounded border border-obsidian-700 bg-obsidian-850 px-1.5 py-1 text-xs text-parchment"
          />
        </label>
        <button
          type="button"
          onClick={handleRegionSubmit}
          className="ml-auto rounded border border-amber-gold-dim bg-obsidian-850 px-3 py-1 text-xs font-medium text-amber-gold hover:border-amber-gold"
        >
          Capturar Região
        </button>
      </div>
    </div>
  );
}
