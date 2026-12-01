import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { crearApp } from './helpers/crear-app.js';

/**
 * CORS (H28): el navegador solo deja que el frontend lea las respuestas si la
 * API devuelve Access-Control-Allow-Origin con su origen.
 *
 * CORS_ORIGINS se fija antes de crear la app porque ConfigModule lee el
 * entorno al importarse (ver crearApp).
 */
describe('CORS (e2e)', () => {
  let app: INestApplication;
  const anterior = process.env.CORS_ORIGINS;

  const permitido = 'https://aura-farmers.example.com';
  const otroPermitido = 'http://localhost:5173';
  const noPermitido = 'https://sitio-ajeno.example.com';

  beforeAll(async () => {
    process.env.CORS_ORIGINS = `${permitido}/, ${otroPermitido}`;
    app = await crearApp();
  });

  afterAll(async () => {
    await app.close();
    if (anterior === undefined) delete process.env.CORS_ORIGINS;
    else process.env.CORS_ORIGINS = anterior;
  });

  it('el preflight desde un origen permitido responde 204 y permite Authorization', async () => {
    const res = await request(app.getHttpServer())
      .options('/api/v1/auth/me')
      .set('Origin', permitido)
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'authorization,content-type')
      .expect(204);

    expect(res.headers['access-control-allow-origin']).toBe(permitido);
    expect(res.headers['access-control-allow-headers']).toMatch(
      /Authorization/,
    );
    expect(res.headers['access-control-allow-methods']).toMatch(/PATCH/);
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();
  });

  it('una petición desde un origen permitido incluye Access-Control-Allow-Origin', async () => {
    // Sin sesión responde 401, pero el navegador igual tiene que poder leerlo.
    const res = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Origin', otroPermitido)
      .expect(401);

    expect(res.headers['access-control-allow-origin']).toBe(otroPermitido);
    expect(res.headers.vary).toMatch(/Origin/);
  });

  it('desde un origen no permitido no incluye Access-Control-Allow-Origin', async () => {
    const preflight = await request(app.getHttpServer())
      .options('/api/v1/auth/me')
      .set('Origin', noPermitido)
      .set('Access-Control-Request-Method', 'GET');
    expect(preflight.headers['access-control-allow-origin']).toBeUndefined();

    const res = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Origin', noPermitido);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('un origen parecido a uno permitido no se acepta', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Origin', `${permitido}.evil.com`);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});
