import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '@Prisma/services';
import { TareaReservasService } from '@Reservas/services';
import { TareaReservasRepository } from '@Reservas/repositories';
import { vi } from 'vitest';
import { crearApp } from './helpers/crear-app.js';

/** BE-10.2: ejecución manual del servicio contra PostgreSQL real del docker-compose. */
describe('BE-10.2 — tarea diaria (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let tarea: TareaReservasService;
  let repository: TareaReservasRepository;
  let duenoId = '';
  let inquilinoId = '';
  const sufijo = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const dueno = {
    nombreUsuario: `tarea_dueno_${sufijo}`,
    email: `tarea_dueno_${sufijo}@example.com`,
    password: 'Str0ngPass',
    rol: 'ARRENDADOR',
  };
  const inquilino = {
    nombreUsuario: `tarea_inq_${sufijo}`,
    email: `tarea_inq_${sufijo}@example.com`,
    password: 'Str0ngPass',
    rol: 'ARRENDATARIO',
  };
  const hoy = new Date('2026-11-16T06:05:00.000Z');
  const fecha = (dia: string) => new Date(`${dia}T12:00:00.000Z`);
  
  async function registrar(usuario: typeof dueno): Promise<string> {
    await request(app.getHttpServer())
      .post('/api/v1/users')
      .send(usuario)
      .expect(201);
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: usuario.email, password: usuario.password })
      .expect(200);
    return login.body.user.id as string;
  }

  async function crearReserva(
    estado: 'CONFIRMADA' | 'EN_CURSO' | 'FINALIZADA',
    inicio: string,
    fin: string,
    finalizada?: string,
  ) {
    const bien = await prisma.bien.create({
      data: {
        arrendadorId: duenoId,
        tipo: 'PROPIEDAD',
        categoria: 'Casa',
        titulo: `Bien BE-10.2 ${sufijo}`,
        descripcion: 'Prueba tarea diaria',
        precio: 50,
        unidadCobro: 'NOCHE',
        departamento: 'San Salvador',
        municipio: 'San Salvador',
      },
    });
    return prisma.reserva.create({
      data: {
        bienId: bien.id,
        arrendatarioId: inquilinoId,
        fechaInicio: fecha(inicio),
        fechaFin: fecha(fin),
        estado,
        finalizadaEn: finalizada ? fecha(finalizada) : null,
      },
    });
  }

  beforeAll(async () => {
    app = await crearApp();
    prisma = app.get(PrismaService);
    tarea = app.get(TareaReservasService);
    repository = app.get(TareaReservasRepository);
    duenoId = await registrar(dueno);
    inquilinoId = await registrar(inquilino);
  });

  afterAll(async () => {
    try {
      if (prisma && duenoId) {
        await prisma.notificacion.deleteMany({
          where: {
            destinatarioId: { in: [duenoId, inquilinoId].filter(Boolean) },
          },
        });
        const filtro = { bien: { arrendadorId: duenoId } };
        await prisma.deposito.deleteMany({ where: { reserva: filtro } });
        await prisma.devolucion.deleteMany({ where: { reserva: filtro } });
        await prisma.pago.deleteMany({ where: { reserva: filtro } });
        await prisma.reserva.deleteMany({ where: filtro });
        await prisma.bien.deleteMany({ where: { arrendadorId: duenoId } });
        await prisma.usuario.deleteMany({
          where: { id: { in: [duenoId, inquilinoId].filter(Boolean) } },
        });
      }
    } finally {
      vi.restoreAllMocks();
      if (app) await app.close();
    }
  });

  it('inicia, cierra, libera y notifica; segunda ejecución no cambia nada', async () => {
    const inicia = await crearReserva('CONFIRMADA', '2026-11-16', '2026-11-20');
    const cierre = await crearReserva('EN_CURSO', '2026-11-01', '2026-11-12');
    const vigente = await crearReserva('EN_CURSO', '2026-11-10', '2026-11-14');
    const resuelta = await crearReserva(
      'FINALIZADA',
      '2026-11-01',
      '2026-11-05',
      '2026-11-10',
    );
    const plazoVigente = await crearReserva(
      'FINALIZADA',
      '2026-11-01',
      '2026-11-05',
      '2026-11-14',
    );
    for (const reserva of [cierre, resuelta, plazoVigente]) {
      await prisma.deposito.create({
        data: { reservaId: reserva.id, importeOriginal: 100 },
      });
    }

    // Aislar la tarea a las filas creadas por esta prueba: jamás procesa el seed
    // ni reservas de otras sesiones en la base compartida.
    const filtro = { bien: { arrendadorId: duenoId } };
    vi.spyOn(repository, 'listarConfirmadas').mockImplementation(() =>
      prisma.reserva.findMany({
        where: { ...filtro, estado: 'CONFIRMADA' },
        select: { id: true, fechaInicio: true },
      }),
    );
    vi.spyOn(repository, 'listarEnCurso').mockImplementation(() =>
      prisma.reserva.findMany({
        where: { ...filtro, estado: 'EN_CURSO', devolucion: null },
        select: { id: true, fechaFin: true },
      }),
    );
    vi.spyOn(repository, 'listarDepositosPendientes').mockImplementation(() =>
      prisma.deposito.findMany({
        where: {
          estado: 'PENDIENTE',
          reserva: { ...filtro, estado: 'FINALIZADA' },
        },
        select: {
          id: true,
          reserva: { select: { finalizadaEn: true, cierreAutomatico: true } },
        },
      }),
    );
    const primera = await tarea.ejecutar(hoy);
    expect(primera).toMatchObject({
      iniciadas: 1,
      finalizadas: 1,
      depositosLiberados: 2,
      errores: 0,
    });
    expect(
      (await prisma.reserva.findUniqueOrThrow({ where: { id: inicia.id } }))
        .estado,
    ).toBe('EN_CURSO');
    expect(
      await prisma.reserva.findUniqueOrThrow({ where: { id: cierre.id } }),
    ).toMatchObject({
      estado: 'FINALIZADA',
      cierreAutomatico: true,
      finalizadaEn: hoy,
    });
    expect(
      (await prisma.reserva.findUniqueOrThrow({ where: { id: vigente.id } }))
        .estado,
    ).toBe('EN_CURSO');
    for (const reserva of [cierre, resuelta]) {
      const deposito = await prisma.deposito.findUniqueOrThrow({
        where: { reservaId: reserva.id },
      });
      expect(deposito).toMatchObject({
        estado: 'LIBERADO',
        resolucionAutomatica: true,
        resueltoPorId: null,
      });
      expect(deposito.importeLiberado.toNumber()).toBe(100);
      expect(deposito.importeRetenido.toNumber()).toBe(0);
      expect(
        await prisma.notificacion.count({
          where: {
            destinatarioId: inquilinoId,
            tipoReferencia: 'DEPOSITO_RESUELTO',
            referenciaId: deposito.id,
          },
        }),
      ).toBe(1);
    }
    expect(
      (
        await prisma.deposito.findUniqueOrThrow({
          where: { reservaId: plazoVigente.id },
        })
      ).estado,
    ).toBe('PENDIENTE');
    expect(await tarea.ejecutar(hoy)).toEqual({
      iniciadas: 0,
      finalizadas: 0,
      depositosLiberados: 0,
      errores: 0,
    });
    expect(
      (await prisma.reserva.findUniqueOrThrow({ where: { id: inicia.id } }))
        .estado,
    ).toBe('EN_CURSO');
    expect(
      (await prisma.reserva.findUniqueOrThrow({ where: { id: cierre.id } }))
        .estado,
    ).toBe('FINALIZADA');
    vi.restoreAllMocks();
  });
});
