import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// DIR_CERTS se resuelve al importar el modulo, asi que el XDG tiene que estar
// puesto antes: de ahi el import dinamico.
const raiz = mkdtempSync(join(tmpdir(), 'arca-setup-'));
process.env.XDG_CONFIG_HOME = raiz;
const certs = join(raiz, 'arca-facturador', 'certs');
mkdirSync(certs, { recursive: true });

const { certExistente } = await import('../src/commands/setup.ts');

after(() => rmSync(raiz, { recursive: true, force: true }));

describe('certExistente', () => {
  test('devuelve null cuando el entorno todavia no tiene certificado', () => {
    assert.equal(certExistente('', 'sinnada'), null);
  });

  test('encuentra el de la ruta convencional aunque la config no lo tenga anotado', () => {
    // Regresion: es el estado en que queda el entorno despues de bajar el .crt
    // de ARCA, y el setup arrancaba preguntando como si faltara el certificado.
    const habitual = join(certs, 'produccion.crt');
    writeFileSync(habitual, 'x');
    assert.equal(certExistente('', 'produccion'), habitual);
    assert.equal(certExistente(undefined, 'produccion'), habitual);
  });

  test('prefiere el anotado en la config sobre el convencional', () => {
    const propio = join(raiz, 'otro.crt');
    writeFileSync(propio, 'x');
    assert.equal(certExistente(propio, 'produccion'), propio);
  });

  test('ignora el anotado si el archivo ya no esta', () => {
    assert.equal(certExistente(join(raiz, 'borrado.crt'), 'homologacion'), null);
  });
});
