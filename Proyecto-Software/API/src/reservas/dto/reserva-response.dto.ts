import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { formatDia } from '@Bienes/utils';
import {
  EstadoReserva,
  EstadoPago,
  EstadoDeposito,
  EstadoFinalBien,
  UnidadCobro,
  type Reserva,
} from '@PrismaClient';
import type { ReservaConsulta } from '@Reservas/repositories';

export class ReservaBienResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  titulo!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
  })
  fotoPrincipalUrl!: string | null;

  @ApiProperty({
    type: Number,
    example: 25.00,
  })
  precio!: number;

  @ApiProperty({
    enum: UnidadCobro,
    enumName: 'UnidadCobro',
  })
  unidadCobro!: UnidadCobro;
}

export class ReservaUsuarioResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  nombreUsuario!: string;
}

export class ReservaPagoResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({
    enum: EstadoPago,
    enumName: 'EstadoPago',
  })
  estado!: EstadoPago;

  @ApiProperty({
    type: Number,
    example: 75.00,
  })
  total!: number;
}

export class ReservaDepositoResponseDto {
  @ApiProperty({
    enum: EstadoDeposito,
    enumName: 'EstadoDeposito',
  })
  estado!: EstadoDeposito;

  @ApiProperty({
    type: Number,
    example: 100.00,
  })
  importeOriginal!: number; 
}

/**
 * Devolución registrada de la reserva (H10). La ven sus dos participantes:
 * el estado final del bien es la base para resolver el depósito.
 */
export class ReservaDevolucionResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'Cuándo se devolvió el bien.',
  })
  fechaDevolucion!: string;

  @ApiProperty({ enum: EstadoFinalBien, enumName: 'EstadoFinalBien' })
  estadoFinalBien!: EstadoFinalBien;

  @ApiPropertyOptional({ type: String, nullable: true })
  observaciones!: string | null;

  @ApiProperty({
    format: 'uuid',
    description: 'Arrendador que registró la devolución.',
  })
  registradoPor!: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'Fecha y hora en que se registró la devolución.',
  })
  registradoEn!: string;
}

/**
 * Representación pública de una solicitud de reserva.
 *
 * Se utiliza tanto para entidades completas de Prisma
 * como para consultas realizadas mediante ReservaRepository.
 */
export class ReservaResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  bienId!: string;

  @ApiProperty({ format: 'uuid' })
  arrendatarioId!: string;

  @ApiProperty({
    format: 'date',
    example: '2026-12-10',
  })
  fechaInicio!: string;

  @ApiProperty({
    format: 'date',
    example: '2026-12-12',
  })
  fechaFin!: string;

  @ApiProperty({
    enum: EstadoReserva,
    enumName: 'EstadoReserva',
    example: EstadoReserva.EN_COLA,
  })
  estado!: EstadoReserva;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'FECHAS_NO_DISPONIBLES',
  })
  motivoResolucion!: string | null;

  @ApiProperty({
    type: String,
    format: 'date-time',
  })
  creadaEn!: string;

  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    nullable: true,
  })
  procesadaEn!: string | null;

  @ApiPropertyOptional({
    type: () => ReservaBienResponseDto,
  })
  bien?: ReservaBienResponseDto;

  @ApiPropertyOptional({
    type: () => ReservaUsuarioResponseDto,
  })
  arrendatario?: ReservaUsuarioResponseDto;

  @ApiPropertyOptional({
    type: () => ReservaUsuarioResponseDto,
  })
  arrendador?: ReservaUsuarioResponseDto;

  @ApiPropertyOptional({
    type: () => ReservaPagoResponseDto,
    nullable: true,
  })
  pago?: ReservaPagoResponseDto | null;

  @ApiPropertyOptional({
    type: () => ReservaDepositoResponseDto,
    nullable: true,
  })
  deposito?: ReservaDepositoResponseDto | null;

  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    nullable: true,
  })
  finalizadaEn?: string | null;

  @ApiPropertyOptional({
    type: Boolean,
    description:
      'true si la reserva se finalizó por vencimiento del plazo y no por una devolución registrada.',
  })
  cierreAutomatico?: boolean;

  @ApiPropertyOptional({
    type: () => ReservaDevolucionResponseDto,
    nullable: true,
    description: 'null mientras no se registre la devolución.',
  })
  devolucion?: ReservaDevolucionResponseDto | null;

  static from(reserva: ReservaConsulta): ReservaResponseDto {
    const pago =
      reserva.pagos.find(
        (item) => item.estado === EstadoPago.SIMULADO_EXITOSO,
      ) ?? reserva.pagos[0];

    return {
      id: reserva.id,
      bienId: reserva.bienId,
      arrendatarioId: reserva.arrendatarioId,
      fechaInicio: formatDia(reserva.fechaInicio),
      fechaFin: formatDia(reserva.fechaFin),
      estado: reserva.estado,
      motivoResolucion: reserva.motivoResolucion,
      creadaEn: reserva.creadaEn.toISOString(),
      procesadaEn: reserva.procesadaEn?.toISOString() ?? null,

      finalizadaEn:
        reserva.finalizadaEn?.toISOString() ?? null,

      cierreAutomatico: reserva.cierreAutomatico,

      bien: {
        id: reserva.bien.id,
        titulo: reserva.bien.titulo,
        fotoPrincipalUrl:
          reserva.bien.fotos[0]?.url ?? null,
        precio: Number(reserva.bien.precio),
        unidadCobro: reserva.bien.unidadCobro,
      },

      arrendatario: {
        id: reserva.arrendatario.id,
        nombreUsuario: reserva.arrendatario.nombreUsuario,
      },

      arrendador: {
        id: reserva.bien.arrendador.id,
        nombreUsuario: reserva.bien.arrendador.nombreUsuario,
      },

      pago: pago
        ? {
            id: pago.id,
            estado: pago.estado,
            total: Number(pago.total),
          }
        : null,

      deposito: reserva.deposito
        ? {
            estado: reserva.deposito.estado,
            importeOriginal:
              Number(reserva.deposito.importeOriginal),
          }
        : null,

      devolucion: reserva.devolucion
        ? {
            id: reserva.devolucion.id,
            fechaDevolucion: reserva.devolucion.fechaDevolucion.toISOString(),
            estadoFinalBien: reserva.devolucion.estadoFinalBien,
            observaciones: reserva.devolucion.observaciones,
            registradoPor: reserva.devolucion.registradoPorId,
            registradoEn: reserva.devolucion.creadoEn.toISOString(),
          }
        : null,
    };
  }

  static fromEntity(reserva: Reserva): ReservaResponseDto {
    return {
      id: reserva.id,
      bienId: reserva.bienId,
      arrendatarioId: reserva.arrendatarioId,
      fechaInicio: formatDia(reserva.fechaInicio),
      fechaFin: formatDia(reserva.fechaFin),
      estado: reserva.estado,
      motivoResolucion: reserva.motivoResolucion,
      creadaEn: reserva.creadaEn.toISOString(),
      procesadaEn: reserva.procesadaEn?.toISOString() ?? null,
    };
  }
}
