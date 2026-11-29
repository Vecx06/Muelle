import { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface MenuItem {
  label: string;
  action: () => void;
}

export interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
}

/** Menú contextual con el aspecto de los de macOS, dentro de la ventana. */
export function ContextMenu({ menu, onClose }: { menu: MenuState; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: menu.x, top: menu.y });

  // Que no se salga de la ventana.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const { width, height } = element.getBoundingClientRect();
    setPosition({
      left: Math.min(menu.x, window.innerWidth - width - 6),
      top: Math.min(menu.y, window.innerHeight - height - 6),
    });
  }, [menu.x, menu.y]);

  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  }, [onClose]);

  return (
    <div ref={ref} className="ctx" style={position} role="menu" onPointerDown={(event) => event.stopPropagation()}>
      {menu.items.map((item) => (
        <button
          key={item.label}
          role="menuitem"
          onClick={() => {
            onClose();
            item.action();
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
