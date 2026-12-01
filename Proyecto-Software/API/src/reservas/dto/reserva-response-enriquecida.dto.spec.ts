import {
  Prisma,
  EstadoPago,
  EstadoReserva,
  EstadoDeposito,
  EstadoFinalBien,
  UnidadCobro,
} from '@PrismaClient';

import type { ReservaConsulta } from '@Reservas/repositories';

import { ReservaResponseDto } from './reserva-response.dto.js';

const base = {
  id: 'reserva-1',
  bienId: 'bien-1',
  arrendatarioId: 'usuario-1',

  fechaInicio: new Date('2026-12-10T00:00:00Z'),
  fechaFin: new Date('2026-12-12T00:00:00Z'),

  estado: EstadoReserva.FINALIZADA,
  motivoResolucion: null,

  creadaEn: new Date('2026-11-01T12:00:00Z'),
  procesadaEn: null,
  finalizadaEn: new Date('2026-12-15T12:00:00Z'),
  cierreAutomatico: false,

  bien: {
    id: 'bien-1',
    titulo: 'Cámara',
    precio: new Prisma.Decimal('25.00'),
    unidadCobro: UnidadCobro.DIA,

    arrendador: {
      id: 'usuario-2',
      nombreUsuario: 'arrendador',
    },

    fotos: [{ url: 'foto.jpg' }],
  },

  arrendatario: {
    id: 'usuario-1',
    nombreUsuario: 'arrendatario',
  },

  pagos: [
    {
      id: 'fallido',
      estado: EstadoPago.SIMULADO_RECHAZADO,
      total: new Prisma.Decimal('75.00'),
    },
    {
      id: 'exitoso',
      estado: EstadoPago.SIMULADO_EXITOSO,
      total: new Prisma.Decimal('75.00'),
    },
  ],

  deposito: {
    estado: EstadoDeposito.LIBERADO,
    importeOriginal: new Prisma.Decimal('100.00'),
  },

  devolucion: {
    id: 'devolucion-1',
    fechaDevolucion: new Date('2026-12-12T21:30:00Z'),
    estadoFinalBien: EstadoFinalBien.DANADO,
    observaciones: 'Rayón en la puerta.',
    registradoPorId: 'usuario-2',
    creadoEn: new Date('2026-12-13T14:05:00Z'),
  },
} as ReservaConsulta;

describe('H27. Consultar las reservas de mis bienes · ReservaResponseDto (BE-6.5)', () => {
  it('AC3: incluye bien, participantes, depósito, finalización y prioriza pago exitoso', () => {
    const dto = ReservaResponseDto.from(base);

    expect(dto.bien).toEqual({
      id: 'bien-1',
      titulo: 'Cámara',
      fotoPrincipalUrl: 'foto.jpg',
      precio: 25,
      unidadCobro: UnidadCobro.DIA,
    });

    expect(dto.arrendador?.nombreUsuario).toBe('arrendador');
    expect(dto.arrendatario?.nombreUsuario).toBe('arrendatario');

    expect(dto.pago?.id).toBe('exitoso');
    expect(dto.pago?.estado).toBe(EstadoPago.SIMULADO_EXITOSO);
    expect(dto.pago?.total).toBe(75);

    expect(dto.deposito?.estado).toBe(EstadoDeposito.LIBERADO);
    expect(dto.deposito?.importeOriginal).toBe(100);

    expect(dto.finalizadaEn).toBe('2026-12-15T12:00:00.000Z');
    expect(dto.cierreAutomatico).toBe(false);
  });

  it('expone cierreAutomatico cuando la reserva se cerró por vencimiento', () => {
    const dto = ReservaResponseDto.from({
      ...base,
      cierreAutomatico: true,
    } as ReservaConsulta);

    expect(dto.cierreAutomatico).toBe(true);
  });

  it('incluye la devolución con quién y cuándo la registró', () => {
    expect(ReservaResponseDto.from(base).devolucion).toEqual({
      id: 'devolucion-1',
      fechaDevolucion: '2026-12-12T21:30:00.000Z',
      estadoFinalBien: EstadoFinalBien.DANADO,
      observaciones: 'Rayón en la puerta.',
      registradoPor: 'usuario-2',
      registradoEn: '2026-12-13T14:05:00.000Z',
    });
  });

  it('selecciona el último intento cuando no existe pago exitoso', () => {
    const dto = ReservaResponseDto.from({
      ...base,
      pagos: [base.pagos[0]],
    } as ReservaConsulta);

    expect(dto.pago?.id).toBe('fallido');
    expect(dto.pago?.estado).toBe(EstadoPago.SIMULADO_RECHAZADO);
    expect(dto.pago?.total).toBe(75);
  });

  it('admite reserva sin fotos, pagos ni depósito', () => {
    const dto = ReservaResponseDto.from({
      ...base,
      pagos: [],
      deposito: null,
      devolucion: null,
      finalizadaEn: null,

      bien: {
        ...base.bien,
        fotos: [],
      },
    } as ReservaConsulta);

    expect(dto.bien?.fotoPrincipalUrl).toBeNull();
    expect(dto.bien?.precio).toBe(25);

    expect(dto.pago).toBeNull();
    expect(dto.deposito).toBeNull();
    expect(dto.devolucion).toBeNull();
    expect(dto.finalizadaEn).toBeNull();
  });
});
