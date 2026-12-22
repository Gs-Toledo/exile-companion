import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { Crop, Maximize2, X } from 'lucide-react';
import type { CapturedImage, CaptureRect } from '../../domain/ports';

export interface SnippingOverlayProps {
  backdrop: CapturedImage | null;
  onCaptureFullScreen: () => void;
  onCaptureRegion: (rect: CaptureRect) => void;
  onClose: () => void;
}

export interface RenderedBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Point {
  x: number;
  y: number;
}

export function computeContainedImageBox(
  containerWidth: number,
  containerHeight: number,
  imageWidth: number,
  imageHeight: number,
): RenderedBox {
  if (containerWidth <= 0 || containerHeight <= 0 || imageWidth <= 0 || imageHeight <= 0) {
    return {
      left: 0,
      top: 0,
      width: Math.max(0, containerWidth),
      height: Math.max(0, containerHeight),
    };
  }

  const containerAspect = containerWidth / containerHeight;
  const imageAspect = imageWidth / imageHeight;

  if (imageAspect > containerAspect) {
    const width = containerWidth;
    const height = width / imageAspect;
    return { left: 0, top: (containerHeight - height) / 2, width, height };
  }

  const height = containerHeight;
  const width = height * imageAspect;
  return { left: (containerWidth - width) / 2, top: 0, width, height };
}

export function mapSelectionToSourceRect(
  selection: RenderedBox,
  renderedBox: RenderedBox,
  sourceRect: CaptureRect,
): CaptureRect {
  if (renderedBox.width <= 0 || renderedBox.height <= 0) {
    return { ...sourceRect };
  }

  const normX = (selection.left - renderedBox.left) / renderedBox.width;
  const normY = (selection.top - renderedBox.top) / renderedBox.height;
  const normW = selection.width / renderedBox.width;
  const normH = selection.height / renderedBox.height;

  const clampedX = Math.max(0, Math.min(1, normX));
  const clampedY = Math.max(0, Math.min(1, normY));
  const clampedRight = Math.max(clampedX, Math.min(1, normX + normW));
  const clampedBottom = Math.max(clampedY, Math.min(1, normY + normH));

  return {
    x: Math.round(sourceRect.x + clampedX * sourceRect.width),
    y: Math.round(sourceRect.y + clampedY * sourceRect.height),
    width: Math.max(1, Math.round((clampedRight - clampedX) * sourceRect.width)),
    height: Math.max(1, Math.round((clampedBottom - clampedY) * sourceRect.height)),
  };
}

export function SnippingOverlay({
  backdrop,
  onCaptureFullScreen,
  onCaptureRegion,
  onClose,
}: SnippingOverlayProps) {
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const dragStartRef = useRef<Point | null>(null);
  const dragCurrentRef = useRef<Point | null>(null);
  const [dragStart, setDragStart] = useState<Point | null>(null);
  const [dragCurrent, setDragCurrent] = useState<Point | null>(null);
  const [rectInput, setRectInput] = useState<CaptureRect>({
    x: 0,
    y: 0,
    width: 640,
    height: 360,
  });

  const getRenderedImageBox = useCallback((): { box: RenderedBox; bounds: DOMRect } | null => {
    const bounds = surfaceRef.current?.getBoundingClientRect();
    if (!bounds) {
      return null;
    }
    const box = backdrop
      ? computeContainedImageBox(bounds.width, bounds.height, backdrop.width, backdrop.height)
      : { left: 0, top: 0, width: bounds.width, height: bounds.height };
    return { box, bounds };
  }, [backdrop]);

  const toClampedPoint = useCallback(
    (clientX: number, clientY: number): Point => {
      const metrics = getRenderedImageBox();
      if (!metrics) {
        return { x: clientX, y: clientY };
      }
      const { box, bounds } = metrics;
      const localX = clientX - bounds.left;
      const localY = clientY - bounds.top;
      return {
        x: Math.max(box.left, Math.min(box.left + box.width, localX)),
        y: Math.max(box.top, Math.min(box.top + box.height, localY)),
      };
    },
    [getRenderedImageBox],
  );

  const finalizeDrag = useCallback(() => {
    const start = dragStartRef.current;
    const current = dragCurrentRef.current;
    if (!start || !current) {
      return;
    }

    const metrics = getRenderedImageBox();
    const rawSelection: RenderedBox = {
      left: Math.min(start.x, current.x),
      top: Math.min(start.y, current.y),
      width: Math.abs(current.x - start.x),
      height: Math.abs(current.y - start.y),
    };

    dragStartRef.current = null;
    dragCurrentRef.current = null;
    setDragStart(null);
    setDragCurrent(null);

    if (
      rawSelection.width < 10 ||
      rawSelection.height < 10 ||
      !metrics ||
      metrics.box.width <= 0 ||
      metrics.box.height <= 0
    ) {
      return;
    }

    const targetSourceRect: CaptureRect = backdrop
      ? backdrop.sourceRect
      : {
          x: 0,
          y: 0,
          width: Math.round(metrics.bounds.width),
          height: Math.round(metrics.bounds.height),
        };
    const scaledRect = mapSelectionToSourceRect(rawSelection, metrics.box, targetSourceRect);
    setRectInput(scaledRect);
    onCaptureRegion(scaledRect);
  }, [backdrop, getRenderedImageBox, onCaptureRegion]);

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

  useEffect(() => {
    if (!dragStart) {
      return;
    }
    const handleWindowMouseMove = (event: MouseEvent) => {
      const point = toClampedPoint(event.clientX, event.clientY);
      dragCurrentRef.current = point;
      setDragCurrent(point);
    };
    const handleWindowMouseUp = () => {
      finalizeDrag();
    };
    window.addEventListener('mousemove', handleWindowMouseMove);
    window.addEventListener('mouseup', handleWindowMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleWindowMouseMove);
      window.removeEventListener('mouseup', handleWindowMouseUp);
    };
  }, [dragStart, finalizeDrag, toClampedPoint]);

  const selectionBox =
    dragStart && dragCurrent
      ? {
          left: Math.min(dragStart.x, dragCurrent.x),
          top: Math.min(dragStart.y, dragCurrent.y),
          width: Math.abs(dragCurrent.x - dragStart.x),
          height: Math.abs(dragCurrent.y - dragStart.y),
        }
      : null;

  const handleMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    const point = toClampedPoint(event.clientX, event.clientY);
    dragStartRef.current = point;
    dragCurrentRef.current = point;
    setDragStart(point);
    setDragCurrent(point);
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
        className="relative my-3 min-h-[180px] flex-1 cursor-crosshair overflow-hidden rounded-md border border-obsidian-700 bg-obsidian-900 select-none"
      >
        {backdrop ? (
          <img
            src={`data:${backdrop.mimeType};base64,${backdrop.dataBase64}`}
            alt="Prévia da tela capturada"
            draggable={false}
            className="h-full w-full object-contain opacity-75"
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
