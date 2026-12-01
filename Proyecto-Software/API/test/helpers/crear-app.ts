import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { configurarApp } from './../../src/app.setup.js';

/**
 * Crea e inicia la aplicación para una prueba e2e, con la misma configuración
 * HTTP que `main.ts` (prefijo, validación y archivos estáticos).
 *
 * `AppModule` se importa aquí y no al principio del archivo porque
 * `ConfigModule.forRoot()` lee el entorno al importarlo: una prueba que
 * cambia una variable, como `UPLOADS_DIR`, tiene que hacerlo antes de llamar
 * a esta función.
 */
export async function crearApp(): Promise<NestExpressApplication> {
  const { AppModule } = await import('./../../src/app.module.js');
  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = moduleFixture.createNestApplication<NestExpressApplication>();
  configurarApp(app);
  await app.init();
  return app;
}
