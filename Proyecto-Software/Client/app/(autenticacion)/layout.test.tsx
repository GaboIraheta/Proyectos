import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import LayoutAutenticacion from "./layout";

vi.mock("next/navigation", () => ({
  usePathname: () => "/login",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

describe("Marco de las pantallas de acceso", () => {
  it("agrupa barra, contenido y pie en un solo contenedor, en ese orden (H0)", () => {
    const { container } = render(
      <LayoutAutenticacion>
        <p>Formulario</p>
      </LayoutAutenticacion>,
    );

    // Con nodos sueltos bajo <body>, al iniciar sesión el pie quedaba arriba y
    // la barra abajo.
    expect(container.children).toHaveLength(1);
    expect(Array.from(container.firstElementChild!.children, (nodo) => nodo.tagName)).toEqual([
      "HEADER",
      "MAIN",
      "FOOTER",
    ]);
  });
});
