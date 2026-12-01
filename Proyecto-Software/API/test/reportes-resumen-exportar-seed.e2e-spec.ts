import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { crearApp } from './helpers/crear-app.js';

const ejecutar = promisify(execFile);

/**
 * Exportación del resumen a CSV (H26, BE-26.2) contra la base con el seed.
 *
 * Antes de probar carga el seed (`npm run db:seed`), que es idempotente y
 * vuelve a fijar las fechas relativas a hoy. Entra por HTTP con los usuarios
 * de demostración del seed. Los datos del seed se quedan en la base.
 *
 * Solo se miran los bienes 1 a 5 del seed: en develop el arrendador A tiene
 * además bienes de otras historias, algunos con el mismo título. Por eso cada
 * línea del CSV se identifica por su posición, que es la misma que la del
 * bien en `GET /reportes/resumen`.
 */
describe('Exportación del resumen a CSV con el seed (integración)', () => {
  let app: INestApplication;
  const token = { A: '', B: '' };

  const DEMO_PASSWORD = 'Demo1234!';
  const ENCABEZADO =
    'Bien,Ingresos (USD),Tasa de ocupación (%),Calificación promedio,Reseñas';

  const bien = (n: number) =>
    `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const BIENES_SEED = [1, 2, 3, 4, 5].map(bien);

  const entrar = async (email: string) =>
    (
      await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email, password: DEMO_PASSWORD })
        .expect(200)
    ).body.accessToken as string;

  const comoBytes = (
    res: request.Response,
    listo: (error: Error | null, cuerpo: Buffer) => void,
  ) => {
    // En Node, la respuesta que recibe el parser es el flujo HTTP.
    const flujo = res as unknown as NodeJS.ReadableStream;
    const partes: Buffer[] = [];
    flujo.on('data', (parte: Buffer) => partes.push(parte));
    flujo.on('end', () => listo(null, Buffer.concat(partes)));
  };

  /**
   * Las líneas del CSV de los bienes del seed, con el número de bien, en el
   * orden del archivo. También comprueba que el CSV tiene una línea por cada
   * fila del resumen JSON del mismo periodo.
   */
  const delSeed = async (sesion: string, periodo = 'ULTIMO_MES') => {
    const [json, csv] = await Promise.all([
      request(app.getHttpServer())
        .get(`/api/v1/reportes/resumen?periodo=${periodo}`)
        .set('Authorization', `Bearer ${sesion}`)
        .expect(200),
      request(app.getHttpServer())
        .get(`/api/v1/reportes/resumen/exportar?periodo=${periodo}`)
        .set('Authorization', `Bearer ${sesion}`)
        .buffer(true)
        .parse(comoBytes)
        .expect(200),
    ]);
    const cuerpo = csv.body as Buffer;
    expect([...cuerpo.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(csv.headers['content-disposition']).toBe(
      `attachment; filename="resumen-desempeno_${json.body.periodo.desde}_${json.body.periodo.hasta}.csv"`,
    );

    const lineas = cuerpo.subarray(3).toString('utf8').split('\r\n');
    // La última línea también termina en CRLF.
    expect(lineas.pop()).toBe('');
    const [encabezado, ...filas] = lineas;
    expect(encabezado).toBe(ENCABEZADO);
    expect(filas).toHaveLength(json.body.bienes.length);

    return (json.body.bienes as { bienId: string }[]).flatMap((fila, i) =>
      BIENES_SEED.includes(fila.bienId)
        ? [[BIENES_SEED.indexOf(fila.bienId) + 1, filas[i]]]
        : [],
    );
  };

  beforeAll(async () => {
    await ejecutar('npm', ['run', 'db:seed'], { env: process.env });

    app = await crearApp();
    token.A = await entrar('arrendador@example.com');
    token.B = await entrar('arrendador2@example.com');
  }, 120_000);

  afterAll(async () => {
    await app?.close();
  });

  it('último mes: las 4 líneas del arrendador A por título, con el Bien 2 sin días disponibles ni calificaciones', async () => {
    expect(await delSeed(token.A)).toEqual([
      [4, 'Mesa de sonido,0.00,100.0,3.0,1'],
      [3, 'Proyector 4K,0.00,0.0,Sin calificaciones,0'],
      [1, 'Salón de eventos,250.00,50.0,4.5,2'],
      [2, 'Taladro industrial,0.00,Sin días disponibles,Sin calificaciones,0'],
    ]);
  });

  it('el Bien 5 del arrendador B no aparece para el A, y B solo ve el suyo', async () => {
    const delA = await delSeed(token.A);
    expect(delA.map(([n]) => n)).not.toContain(5);

    const delB = await delSeed(token.B);
    expect(delB.map(([n]) => n)).toEqual([5]);
  });

  it('último año: el archivo tiene una línea por fila del resumen y el periodo en el nombre', async () => {
    const delA = await delSeed(token.A, 'ULTIMO_ANIO');
    expect(delA.map(([n]) => n)).toHaveLength(4);
  });
});
