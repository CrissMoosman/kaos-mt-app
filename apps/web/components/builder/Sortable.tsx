"use client";

import type React from "react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

export type HandleProps = React.HTMLAttributes<HTMLElement>;

/**
 * A vertical list reordered by dragging its ⠿ handle: with a mouse, a finger
 * (press and hold briefly, so scrolling still works), or the keyboard (focus
 * the handle, Space, arrows, Space).
 */
export function SortableList(props: {
  ids: string[];
  onMove: (from: number, to: number) => void;
  children: (id: string, index: number, handle: HandleProps, dragging: boolean) => React.ReactNode;
  className?: string;
  label: string;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const from = props.ids.indexOf(String(e.active.id));
    const to = props.ids.indexOf(String(e.over.id));
    if (from >= 0 && to >= 0) props.onMove(from, to);
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={onDragEnd}
      accessibility={{ screenReaderInstructions: { draggable: `To move ${props.label}, press Space, use the arrow keys, then press Space again.` } }}
    >
      <SortableContext items={props.ids} strategy={verticalListSortingStrategy}>
        <ol className={props.className}>
          {props.ids.map((id, i) => (
            <SortableItem key={id} id={id}>
              {(handle, dragging) => props.children(id, i, handle, dragging)}
            </SortableItem>
          ))}
        </ol>
      </SortableContext>
    </DndContext>
  );
}

function SortableItem(props: { id: string; children: (handle: HandleProps, dragging: boolean) => React.ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: props.id });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    position: "relative",
    zIndex: isDragging ? 20 : undefined,
  };
  return (
    <li ref={setNodeRef} style={style} className={isDragging ? "dragging" : undefined}>
      {props.children({ ...attributes, ...listeners } as HandleProps, isDragging)}
    </li>
  );
}

export function DragHandle(props: { handle: HandleProps; label: string }) {
  return (
    <button type="button" className="drag-handle" aria-label={props.label} {...props.handle}>
      ⠿
    </button>
  );
}
