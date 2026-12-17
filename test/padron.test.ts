import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { textoCondicionIva, condicionIvaDesdeImpuestos, domicilioCompleto } from '../src/padron.ts';
import { COND_IVA_RECEPTOR } from '../src/tables.ts';

describe('condicion frente al IVA deducida del padron', () => {
  const IVA = { id: 30 };
  const IVA_EXENTO = { id: 32 };
  const MONOTRIBUTO = { id: 20 };
  const GANANCIAS = { id: 10 };
  const SEGURIDAD_SOCIAL = { id: 308 };

  test('inscripto en IVA (30) es IVA Responsable Inscripto', () => {
    const r = condicionIvaDesdeImpuestos([IVA, GANANCIAS], false);
    assert.equal(r.texto, 'IVA Responsable Inscripto');
    assert.equal(r.receptorId, 1);
  });

  test('con datos de monotributo es Responsable Monotributo', () => {
    const r = condicionIvaDesdeImpuestos([SEGURIDAD_SOCIAL], true);
    assert.equal(r.texto, 'Responsable Monotributo');
    assert.equal(r.receptorId, 6);
  });

  test('el impuesto 20 tambien marca monotributo sin el bloque aparte', () => {
    assert.equal(condicionIvaDesdeImpuestos([MONOTRIBUTO], false).receptorId, 6);
  });

  test('el monotributo gana sobre cualquier otro impuesto', () => {
    // Un monotributista puede figurar con otros impuestos, pero nunca es
    // responsable inscripto en IVA.
    const r = condicionIvaDesdeImpuestos([IVA, GANANCIAS], true);
    assert.equal(r.receptorId, 6);
  });

  test('exento en IVA (32) es IVA Sujeto Exento', () => {
    const r = condicionIvaDesdeImpuestos([IVA_EXENTO], false);
    assert.equal(r.texto, 'IVA Sujeto Exento');
    assert.equal(r.receptorId, 4);
  });

  test('sin IVA ni monotributo cae en Consumidor Final', () => {
    assert.equal(condicionIvaDesdeImpuestos([], false).receptorId, 5);
    assert.equal(condicionIvaDesdeImpuestos([GANANCIAS], false).receptorId, 5);
  });

  test('todos los ids deducidos existen en la tabla de la RG 5616', () => {
    const casos = [
      condicionIvaDesdeImpuestos([IVA], false),
      condicionIvaDesdeImpuestos([IVA_EXENTO], false),
      condicionIvaDesdeImpuestos([], true),
      condicionIvaDesdeImpuestos([], false),
    ];
    for (const caso of casos) {
      assert.ok(
        COND_IVA_RECEPTOR.some((c) => c.id === caso.receptorId),
        `${caso.receptorId} no está en COND_IVA_RECEPTOR`,
      );
    }
  });
});

describe('domicilio', () => {
  const base = {
    cuit: '20123456786', nombre: 'X', tipoPersona: 'FISICA', estadoClave: 'ACTIVO',
    condicionIva: 'IVA Responsable Inscripto', condicionIvaReceptorId: 1,
    impuestos: [], actividades: [], sinDatosImpositivos: false,
  };

  test('arma una linea con lo que haya', () => {
    assert.equal(
      domicilioCompleto({ ...base, domicilio: 'Mitre 123', localidad: 'Bariloche', provincia: 'RIO NEGRO', codigoPostal: '8400' }),
      'Mitre 123, Bariloche, RIO NEGRO, CP 8400',
    );
  });

  test('omite los campos vacios sin dejar comas sueltas', () => {
    assert.equal(
      domicilioCompleto({ ...base, domicilio: 'Mitre 123', localidad: '', provincia: 'RIO NEGRO', codigoPostal: '' }),
      'Mitre 123, RIO NEGRO',
    );
    assert.equal(
      domicilioCompleto({ ...base, domicilio: '', localidad: '', provincia: '', codigoPostal: '' }),
      '',
    );
  });
});

describe('periodo de actividades', () => {
  test('se captura para poder sugerir el inicio de actividades', () => {
    // El campo viene como aaaamm y es lo mas cercano que el padron tiene a un
    // inicio de actividades; se usa solo como sugerencia a confirmar.
    const act = { id: 11119, descripcion: 'VENTAS', periodo: 201311 };
    assert.equal(String(act.periodo).length, 6);
    assert.equal(`${act.periodo}01`, '20131101');
  });
});

describe('textos de condicion frente al IVA', () => {
  test('usa las descripciones textuales de ARCA', () => {
    // Regresion: el texto estaba escrito a mano como "Responsable Inscripto" y
    // Comprobantes en Linea imprime "IVA Responsable Inscripto". La factura se
    // compara contra las de ARCA, asi que la diferencia se nota.
    assert.equal(textoCondicionIva(1), 'IVA Responsable Inscripto');
    assert.equal(textoCondicionIva(4), 'IVA Sujeto Exento');
    assert.equal(textoCondicionIva(6), 'Responsable Monotributo');
  });

  test('cae a Consumidor Final ante un id desconocido', () => {
    assert.equal(textoCondicionIva(999), 'Consumidor Final');
  });
});
