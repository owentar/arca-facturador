import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { normalizarConfig, configDe, CONFIG_DEFAULT } from '../src/config.ts';
import { cambiosEmisor } from '../src/commands/emisor.ts';
import { numerosDePuntoVenta, puntoDeVentaDeBaja } from '../src/tables.ts';

describe('migracion de configs viejas (certPath suelto en la raiz)', () => {
  const vieja = {
    entorno: 'homologacion',
    cuit: '20123456786',
    razonSocial: 'Perez Juan Carlos',
    domicilio: 'Calle 1',
    certPath: '/home/u/.config/arca-facturador/certs/homologacion.crt',
    keyPath: '/home/u/.config/arca-facturador/certs/homologacion.key',
    ptoVtaFe: 1,
    ptoVtaFex: 2,
    defaults: { monedaExterior: 'DOL', idiomaCbte: 2, umed: 7 },
  };

  test('conserva los datos del emisor, que son comunes a los dos entornos', () => {
    const c = normalizarConfig(vieja);
    assert.equal(c.cuit, '20123456786');
    assert.equal(c.razonSocial, 'Perez Juan Carlos');
    assert.equal(c.domicilio, 'Calle 1');
  });

  test('el certificado suelto se asigna al entorno que esa config declaraba', () => {
    const c = normalizarConfig(vieja);
    const homo = configDe(c, 'homologacion');
    assert.equal(homo.certPath, vieja.certPath);
    assert.equal(homo.keyPath, vieja.keyPath);
    assert.equal(homo.ptoVtaFe, 1);
    assert.equal(homo.ptoVtaFex, 2);
  });

  test('NO se filtra a produccion: el cert de testing no vale ahi', () => {
    const c = normalizarConfig(vieja);
    const prod = configDe(c, 'produccion');
    assert.equal(prod.certPath, '');
    assert.equal(prod.keyPath, '');
    assert.equal(prod.ptoVtaFe, null);
    assert.equal(prod.ptoVtaFex, null);
  });

  test('una config vieja de produccion asigna al entorno produccion', () => {
    const c = normalizarConfig({ ...vieja, entorno: 'produccion' });
    assert.equal(configDe(c, 'produccion').certPath, vieja.certPath);
    assert.equal(configDe(c, 'homologacion').certPath, '');
  });
});

describe('configs ya en la forma nueva', () => {
  const nueva = {
    entorno: 'produccion',
    cuit: '20123456786',
    razonSocial: 'X',
    domicilio: 'Y',
    entornos: {
      homologacion: { certPath: '/h.crt', keyPath: '/h.key', ptoVtaFe: 1, ptoVtaFex: 2 },
      produccion: { certPath: '/p.crt', keyPath: '/p.key', ptoVtaFe: 5, ptoVtaFex: 6 },
    },
    defaults: { monedaExterior: 'DOL', idiomaCbte: 2, umed: 7 },
  };

  test('mantiene los dos entornos separados', () => {
    const c = normalizarConfig(nueva);
    assert.equal(configDe(c, 'homologacion').certPath, '/h.crt');
    assert.equal(configDe(c, 'produccion').certPath, '/p.crt');
    assert.equal(configDe(c, 'homologacion').ptoVtaFe, 1);
    assert.equal(configDe(c, 'produccion').ptoVtaFe, 5);
  });

  test('la forma nueva gana sobre un resto de la vieja', () => {
    const mixta = { ...nueva, certPath: '/viejo.crt', keyPath: '/viejo.key' };
    const c = normalizarConfig(mixta);
    assert.equal(configDe(c, 'produccion').certPath, '/p.crt');
  });
});

describe('configs incompletas o corruptas', () => {
  test('un objeto vacio da la config por defecto sin romper', () => {
    const c = normalizarConfig({});
    assert.equal(c.entorno, 'homologacion');
    assert.equal(c.cuit, '');
    assert.deepEqual(configDe(c, 'homologacion'), {
      certPath: '', keyPath: '', ptoVtaFe: null, ptoVtaFex: null,
    });
    assert.deepEqual(configDe(c, 'produccion'), configDe(c, 'homologacion'));
  });

  test('un entorno desconocido cae en homologacion, nunca en produccion', () => {
    assert.equal(normalizarConfig({ entorno: 'staging' }).entorno, 'homologacion');
    assert.equal(normalizarConfig({ entorno: 42 }).entorno, 'homologacion');
  });

  test('completa los defaults que falten', () => {
    const c = normalizarConfig({ defaults: { monedaExterior: 'EUR' } });
    assert.equal(c.defaults.monedaExterior, 'EUR');
    assert.equal(c.defaults.idiomaCbte, CONFIG_DEFAULT.defaults.idiomaCbte);
    assert.equal(c.defaults.umed, CONFIG_DEFAULT.defaults.umed);
  });

  test('ignora tipos equivocados en vez de propagarlos', () => {
    const c = normalizarConfig({ cuit: 20123456786, certPath: 123, ptoVtaFe: 'uno' });
    assert.equal(c.cuit, '');
    assert.equal(configDe(c, 'homologacion').certPath, '');
    assert.equal(configDe(c, 'homologacion').ptoVtaFe, null);
  });

  test('los dos entornos son objetos independientes, no el mismo', () => {
    const c = normalizarConfig({});
    c.entornos.homologacion.ptoVtaFe = 99;
    assert.equal(c.entornos.produccion.ptoVtaFe, null);
  });
});

describe('cambiosEmisor', () => {
  const base = {
    razonSocial: 'Perez Juan Carlos',
    domicilio: 'San Martin 500 - Bariloche, Rio Negro, Argentina',
    condicionIva: 'Responsable Inscripto',
    ingresosBrutos: '12345678',
    inicioActividades: '20200101',
  };

  test('no reporta nada si no cambio nada', () => {
    assert.deepEqual(cambiosEmisor(base, { ...base }), []);
  });

  test('detecta la mudanza', () => {
    const despues = { ...base, domicilio: 'Calle Nueva 100 - Bariloche, Rio Negro, Argentina' };
    assert.deepEqual(cambiosEmisor(base, despues), ['domicilio']);
  });

  test('trata vacio y ausente como lo mismo, para no mostrar cambios falsos', () => {
    const sin = { ...base, ingresosBrutos: '' };
    assert.deepEqual(cambiosEmisor(sin, { ...sin, ingresosBrutos: undefined as unknown as string }), []);
  });

  test('reporta varios y en el orden en que se piden', () => {
    const despues = { ...base, razonSocial: 'Otro', condicionIva: 'Responsable Monotributo' };
    assert.deepEqual(cambiosEmisor(base, despues), ['razonSocial', 'condicionIva']);
  });
});

describe('puntos de venta: los dos servicios nombran distinto las columnas', () => {
  // WSFEv1 devuelve Nro/Bloqueado/FchBaja; WSFEX, Pve_Nro/Pve_Bloqueado/Pve_FchBaja.
  const fev1 = [{ Nro: 4, EmisionTipo: 'CAE - Ri Iva', Bloqueado: 'N', FchBaja: 'NULL' }];
  const fex = [{ Pve_Nro: 5, Pve_Bloqueado: 'N', Pve_FchBaja: '' }];

  test('lee el numero en las dos formas', () => {
    // Regresion: solo se miraba Nro, asi que el punto de venta de factura E
    // aparecia en la tabla pero el selector quedaba sin opciones.
    assert.deepEqual(numerosDePuntoVenta(fev1), [4]);
    assert.deepEqual(numerosDePuntoVenta(fex), [5]);
    assert.deepEqual(numerosDePuntoVenta([...fev1, ...fex]), [4, 5]);
  });

  test('descarta los bloqueados en las dos formas', () => {
    assert.equal(puntoDeVentaDeBaja({ Bloqueado: 'S' }), true);
    assert.equal(puntoDeVentaDeBaja({ Pve_Bloqueado: 'S' }), true);
    assert.equal(puntoDeVentaDeBaja({ Pve_Bloqueado: 'N' }), false);
  });

  test('descarta los dados de baja, sin confundir NULL con una fecha', () => {
    assert.equal(puntoDeVentaDeBaja({ Nro: 1, FchBaja: 'NULL' }), false);
    assert.equal(puntoDeVentaDeBaja({ Nro: 1, FchBaja: '' }), false);
    assert.equal(puntoDeVentaDeBaja({ Nro: 1, FchBaja: '20260105' }), true);
    assert.equal(puntoDeVentaDeBaja({ Pve_Nro: 5, Pve_FchBaja: '20260105' }), true);
  });

  test('ignora filas sin numero reconocible en vez de devolver NaN', () => {
    assert.deepEqual(numerosDePuntoVenta([{ Otro: 9 }, { Pve_Nro: 0 }]), []);
  });
});
