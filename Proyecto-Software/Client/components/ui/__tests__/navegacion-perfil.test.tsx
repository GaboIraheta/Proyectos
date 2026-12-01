import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NavegacionSuperior } from "../navegacion-superior";

const ruta = vi.hoisted(() => ({ actual: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => ruta.actual }));

beforeEach(() => {
  ruta.actual = "/";
  // `noLeidas` fijo evita la consulta del contador; el stub es solo por si acaso.
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
});
afterEach(() => vi.unstubAllGlobals());

const abrirMenuUsuario = (nombre: string) =>
  userEvent.click(screen.getByRole("button", { name: new RegExp(nombre) }));

describe("NavegacionSuperior: acceso al perfil y la verificación (H17)", () => {
  it.each(["arrendatario", "arrendador"] as const)(
    "%s: el menú del usuario lleva a /perfil y conserva «Cerrar sesión»",
    async (rol) => {
      const onCerrarSesion = vi.fn();
      render(
        <NavegacionSuperior rol={rol} nombreUsuario="ana_m" noLeidas={0} onCerrarSesion={onCerrarSesion} />,
      );
      await abrirMenuUsuario("ana_m");
      const menu = screen.getByRole("menu");
      const perfil = within(menu).getByRole("menuitem", { name: "Mi perfil y verificación" });
      expect(perfil).toHaveAttribute("href", "/perfil");
      expect(perfil).not.toHaveAttribute("aria-current");

      await userEvent.click(within(menu).getByRole("menuitem", { name: "Cerrar sesión" }));
      expect(onCerrarSesion).toHaveBeenCalledOnce();
    },
  );

  it("sin `onCerrarSesion`, el menú se abre igual con el enlace al perfil", async () => {
    render(<NavegacionSuperior rol="arrendatario" nombreUsuario="ana_m" noLeidas={0} />);
    await abrirMenuUsuario("ana_m");
    const menu = screen.getByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: "Mi perfil y verificación" })).toHaveAttribute(
      "href",
      "/perfil",
    );
    expect(within(menu).queryByRole("menuitem", { name: "Cerrar sesión" })).not.toBeInTheDocument();
  });

  it("en /perfil, la opción del menú queda marcada como página actual", async () => {
    ruta.actual = "/perfil";
    render(<NavegacionSuperior rol="arrendador" nombreUsuario="jose_r" noLeidas={0} onCerrarSesion={vi.fn()} />);
    await abrirMenuUsuario("jose_r");
    expect(screen.getByRole("menuitem", { name: "Mi perfil y verificación" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("menú móvil: el bloque del usuario lleva a /perfil", async () => {
    render(<NavegacionSuperior rol="arrendatario" nombreUsuario="ana_m" noLeidas={0} onCerrarSesion={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Abrir menú" }));
    const menuMovil = document.getElementById("menu-movil")!;
    expect(
      within(menuMovil).getByRole("link", { name: "ana_m, mi perfil y verificación" }),
    ).toHaveAttribute("href", "/perfil");
  });

  it("visitante: no hay enlace al perfil", async () => {
    render(<NavegacionSuperior rol="visitante" />);
    await userEvent.click(screen.getByRole("button", { name: "Abrir menú" }));
    expect(screen.queryByRole("link", { name: /perfil/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /perfil/i })).not.toBeInTheDocument();
  });
});
