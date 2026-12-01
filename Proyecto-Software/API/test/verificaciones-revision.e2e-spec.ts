import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '@Prisma/services';
import { esZonaUtc } from '@Verificaciones/repositories';
import { RevisionSimuladaService } from '@Verificaciones/services';
import { crearApp } from './helpers/crear-app.js';

/**
 * Revisión simulada de documentos (H18, BE-18.1) de punta a punta: se sube el
 * documento por HTTP (BE-17.1), se ejecuta la revisión y se consulta el estado
 * (BE-17.2), contra la base real (DATABASE_URL).
 *
 * Aquí el cron está apagado (NODE_ENV=test) y la revisión se ejecuta a mano.
 * Para no esperar los 10 segundos, a las solicitudes subidas por HTTP se les
 * restan 11 segundos del `creada_en` guardado: la espera la sigue midiendo
 * PostgreSQL. La base de pruebas debe estar en UTC. La prueba con el cron real
 * y el tiempo real está en `verificaciones-revision-cron.e2e-spec.ts`.
 */
describe('Revisión simulada de documentos (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let revision: RevisionSimuladaService;

  const sufijo = Date.now().toString(36);
  const password = 'Str0ngPass';
  const nuevoUsuario = (prefijo: string, rol: string) => ({
    nombreUsuario: `${prefijo}_${sufijo}`,
    email: `${prefijo}_${sufijo}@example.com`,
    password,
    rol,
  });
  const arrendatario = nuevoUsuario('verif_rev_ten', 'ARRENDATARIO');
  const arrendador = nuevoUsuario('verif_rev_arr', 'ARRENDADOR');

  let tokenArrendatario = '';
  let tokenArrendador = '';
  let arrendatarioId = '';
  let arrendadorId = '';

  const MOTIVO = 'Documento no válido (revisión simulada).';
  const jpg = () =>
    Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(256)]);
  const png = () =>
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(256),
    ]);

  const cargar = (token: string, nombre: string, contenido = jpg()) =>
    request(app.getHttpServer())
      .post('/api/v1/verificaciones')
      .set('Authorization', `Bearer ${token}`)
      .attach('documento', contenido, { filename: nombre })
      .expect(201);

  const miEstado = (token: string) =>
    request(app.getHttpServer())
      .get('/api/v1/verificaciones/mi-estado')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

  /**
   * Resta 11 segundos al `creada_en` guardado de las solicitudes EN_REVISION
   * de los usuarios de la prueba y ejecuta la revisión. `ahora` es el valor
   * que quedará en `revisadoEn`.
   */
  const revisarDentroDe11s = () => {
    const ahora = new Date();
    const corrida = (async () => {
      await prisma.$executeRaw`
        UPDATE "SolicitudesVerificacion"
        SET creada_en = creada_en - INTERVAL '11 seconds'
        WHERE estado = 'EN_REVISION'
          AND usuario_id = ANY(${usuarios()}::uuid[])`;
      return revision.procesarPendientes(ahora);
    })();
    return { ahora, corrida };
  };

  const avisosDe = (usuarioId: string) =>
    prisma.notificacion.findMany({
      where: { destinatarioId: usuarioId, moduloOrigen: 'VERIFICACION' },
      orderBy: { creadaEn: 'asc' },
    });

  const usuarios = () => [arrendatarioId, arrendadorId].filter(Boolean);

  const registrarEIniciarSesion = async (usuario: typeof arrendatario) => {
    await request(app.getHttpServer())
      .post('/api/v1/users')
      .send(usuario)
      .expect(201);
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: usuario.email, password: usuario.password })
      .expect(200);
    return {
      token: login.body.accessToken as string,
      id: login.body.user.id as string,
    };
  };

  beforeAll(async () => {
    app = await crearApp();
    prisma = app.get(PrismaService);
    revision = app.get(RevisionSimuladaService);
    const [{ zona }] = await prisma.$queryRaw<
      { zona: string }[]
    >`SELECT current_setting('TimeZone') AS zona`;
    if (!esZonaUtc(zona)) {
      throw new Error(
        `La base de pruebas está en "${zona}": la revisión simulada requiere PostgreSQL en UTC.`,
      );
    }

    ({ token: tokenArrendatario, id: arrendatarioId } =
      await registrarEIniciarSesion(arrendatario));
    ({ token: tokenArrendador, id: arrendadorId } =
      await registrarEIniciarSesion(arrendador));
  });

  beforeEach(async () => {
    await prisma.notificacion.deleteMany({
      where: { destinatarioId: { in: usuarios() } },
    });
    await prisma.solicitudVerificacion.deleteMany({
      where: { usuarioId: { in: usuarios() } },
    });
  });

  afterAll(async () => {
    // Avisos y solicitudes primero: las FK a Usuarios no son en cascada.
    try {
      if (prisma && usuarios().length > 0) {
        await prisma.notificacion.deleteMany({
          where: { destinatarioId: { in: usuarios() } },
        });
        await prisma.solicitudVerificacion.deleteMany({
          where: { usuarioId: { in: usuarios() } },
        });
        await prisma.usuario.deleteMany({
          where: { id: { in: usuarios() } },
        });
      }
    } finally {
      await app?.close();
    }
  });

  it('cedula.jpg: queda VERIFICADO, con solicitudId y revisadoEn, y recibe el aviso de aprobación', async () => {
    const carga = await cargar(tokenArrendatario, 'cedula.jpg');
    const { ahora, corrida } = revisarDentroDe11s();
    await expect(corrida).resolves.toEqual({ resueltas: 1, sinDocumento: 0 });

    const estado = await miEstado(tokenArrendatario);
    expect(estado.body).toEqual({
      estado: 'VERIFICADO',
      motivo: null,
      solicitudId: carga.body.id,
      revisadoEn: ahora.toISOString(),
    });

    const avisos = await avisosDe(arrendatarioId);
    expect(avisos).toHaveLength(1);
    expect(avisos[0]).toMatchObject({
      titulo: 'Resultado de tu verificación',
      mensaje: 'Tu documento fue aprobado. Ya estás verificado.',
      moduloOrigen: 'VERIFICACION',
      tipoReferencia: 'SOLICITUD_VERIFICACION',
      referenciaId: carga.body.id,
      estado: 'NO_LEIDA',
    });
  });

  it('rechazar_1.png: queda RECHAZADO con el motivo exacto y recibe el aviso con el motivo', async () => {
    const carga = await cargar(tokenArrendador, 'rechazar_1.png', png());
    const { ahora, corrida } = revisarDentroDe11s();
    await corrida;

    const estado = await miEstado(tokenArrendador);
    expect(estado.body).toEqual({
      estado: 'RECHAZADO',
      motivo: MOTIVO,
      solicitudId: carga.body.id,
      revisadoEn: ahora.toISOString(),
    });

    const [aviso] = await avisosDe(arrendadorId);
    expect(aviso).toMatchObject({
      mensaje: `Tu documento fue rechazado: ${MOTIVO}`,
      tipoReferencia: 'SOLICITUD_VERIFICACION',
      referenciaId: carga.body.id,
    });
  });

  it('el nombre se compara sin distinguir mayúsculas', async () => {
    await cargar(tokenArrendatario, 'mi-ReChAzAr.jpg');
    await revisarDentroDe11s().corrida;

    expect((await miEstado(tokenArrendatario)).body.estado).toBe('RECHAZADO');
  });

  it('antes de 10 segundos la solicitud sigue EN_REVISION, aunque el reloj de la aplicación vaya adelantado', async () => {
    await cargar(tokenArrendatario, 'cedula.jpg');

    await expect(revision.procesarPendientes(new Date())).resolves.toEqual({
      resueltas: 0,
      sinDocumento: 0,
    });
    await expect(
      revision.procesarPendientes(new Date(Date.now() + 3_600_000)),
    ).resolves.toEqual({ resueltas: 0, sinDocumento: 0 });

    expect((await miEstado(tokenArrendatario)).body.estado).toBe('EN_REVISION');
    expect(await avisosDe(arrendatarioId)).toHaveLength(0);
  });

  it('tras un rechazo se puede enviar otro documento, que se revisa con su propio aviso', async () => {
    await cargar(tokenArrendatario, 'rechazar_1.png');
    await revisarDentroDe11s().corrida;

    const segunda = await cargar(tokenArrendatario, 'cedula.jpg');
    expect((await miEstado(tokenArrendatario)).body).toMatchObject({
      estado: 'EN_REVISION',
      solicitudId: segunda.body.id,
      motivo: null,
    });

    await revisarDentroDe11s().corrida;

    expect((await miEstado(tokenArrendatario)).body).toMatchObject({
      estado: 'VERIFICADO',
      solicitudId: segunda.body.id,
    });
    const avisos = await avisosDe(arrendatarioId);
    expect(avisos.map((a) => a.mensaje)).toEqual([
      `Tu documento fue rechazado: ${MOTIVO}`,
      'Tu documento fue aprobado. Ya estás verificado.',
    ]);
  });

  it('una segunda ejecución no cambia el estado, ni revisadoEn, ni duplica el aviso', async () => {
    await cargar(tokenArrendatario, 'cedula.jpg');
    await revisarDentroDe11s().corrida;
    const antes = (await miEstado(tokenArrendatario)).body as unknown;

    await expect(revisarDentroDe11s().corrida).resolves.toEqual({
      resueltas: 0,
      sinDocumento: 0,
    });

    expect((await miEstado(tokenArrendatario)).body).toEqual(antes);
    expect(await avisosDe(arrendatarioId)).toHaveLength(1);
  });

  it('una solicitud resuelta no bloquea una carga nueva (AF-97)', async () => {
    await cargar(tokenArrendatario, 'cedula.jpg');
    await revisarDentroDe11s().corrida;

    await cargar(tokenArrendatario, 'cedula-renovada.jpg');
    expect((await miEstado(tokenArrendatario)).body.estado).toBe('EN_REVISION');
  });
});
