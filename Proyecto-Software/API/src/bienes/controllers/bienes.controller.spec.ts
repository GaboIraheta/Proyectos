import { ROLES_KEY } from '@Auth/decorators';
import { Rol } from '@PrismaClient';
import { BienesController } from './bienes.controller.js';

const create = Object.getOwnPropertyDescriptor(
  BienesController.prototype,
  'create',
)!.value as object;

describe('H1. Publicar una propiedad en renta · BienesController.create', () => {
  it('AC6: solo el ARRENDADOR puede publicar; el RolesGuard responde 403 a un arrendatario', () => {
    expect(Reflect.getMetadata(ROLES_KEY, create)).toEqual([Rol.ARRENDADOR]);
  });
});
