import { defineConfig } from 'vitest/config';
import tsconfigPaths from 'vite-tsconfig-paths';

export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    fileParallelism: false,
    maxWorkers: 1,
    hookTimeout: 30000,
    // El procesador de fondo de la cola de reservas resolvería las solicitudes
    // que las pruebas dejan EN_COLA a propósito. Por defecto ya está apagado
    // con NODE_ENV=test, pero un .env copiado de .env.example lo enciende con
    // COLA_RESERVAS_ACTIVA=true; aquí se fuerza apagado. Las pruebas que
    // necesitan procesar la cola llaman a ProcesadorColaService a mano.
    // La revisión simulada de documentos (H18) también queda apagada: con
    // NODE_ENV=test ya lo está, y esto la apaga aunque falte NODE_ENV. La
    // prueba del cron real levanta su propio proceso con su configuración.
    env: {
      COLA_RESERVAS_ACTIVA: 'false',
      REVISION_VERIFICACION_ACTIVA: 'false',
    },
  },
});
