import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PieDePagina } from "../pie-de-pagina";

describe("PieDePagina", () => {
  it("«Verificación» lleva al perfil, donde está la verificación de identidad (H18)", () => {
    render(<PieDePagina />);
    expect(screen.getByRole("link", { name: "Verificación" })).toHaveAttribute("href", "/perfil");
  });

  it("ningún enlace apunta a una ruta de verificación que no existe", () => {
    render(<PieDePagina />);
    for (const enlace of screen.getAllByRole("link")) {
      expect(enlace.getAttribute("href")).not.toMatch(/^\/verificaci/);
    }
  });
});
