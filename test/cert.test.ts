import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  cuitDeCertificado,
  cuitDeSubject,
  limpiarCacheDeCertificados,
  verificarCuitDelCertificado,
} from '../src/cert.ts';

const dir = mkdtempSync(join(tmpdir(), 'arca-cert-'));

const MIO = '20123456786';
const AJENO = '27111111114';

/** Un autofirmado con el mismo subject que exige ARCA. */
function certificar(nombre: string, serialNumber: string): string {
  const key = join(dir, `${nombre}.key`);
  const crt = join(dir, `${nombre}.crt`);
  execFileSync('openssl', ['genrsa', '-out', key, '2048'], { stdio: 'ignore' });
  execFileSync(
    'openssl',
    [
      'req', '-new', '-x509', '-key', key, '-out', crt, '-days', '30',
      '-subj', `/C=AR/O=Prueba/CN=facturador/serialNumber=${serialNumber}`,
    ],
    { stdio: 'ignore' },
  );
  return crt;
}

let mio = '';
let ajeno = '';
let sinCuit = '';

before(() => {
  mio = certificar('mio', `CUIT ${MIO}`);
  ajeno = certificar('ajeno', `CUIT ${AJENO}`);
  sinCuit = certificar('sincuit', 'nada-de-cuit');
  limpiarCacheDeCertificados();
});

after(() => rmSync(dir, { recursive: true, force: true }));

describe('cuitDeSubject — formatos de las distintas implementaciones', () => {
  // Verificados contra los binarios reales: OpenSSL 3 en Linux y LibreSSL 3.3.6
  // en macOS 26.2, que es el openssl que trae el sistema y el unico en el PATH.
  test('LibreSSL imprime el subject con barras', () => {
    assert.equal(
      cuitDeSubject('subject= /C=AR/O=Prueba/CN=facturador/serialNumber=CUIT 20123456786'),
      '20123456786',
    );
  });

  test('OpenSSL 3 lo imprime con comas', () => {
    assert.equal(
      cuitDeSubject('subject=C=AR, O=Prueba, CN=facturador, serialNumber=CUIT 20123456786'),
      '20123456786',
    );
  });

  test('tolera el espaciado alrededor del igual', () => {
    assert.equal(
      cuitDeSubject('subject=C = AR, O = Prueba, serialNumber = CUIT 20123456786'),
      '20123456786',
    );
  });

  test('tambien sin el prefijo CUIT', () => {
    assert.equal(cuitDeSubject('subject=serialNumber=20123456786'), '20123456786');
  });

  test('un subject sin serialNumber no da CUIT', () => {
    assert.equal(cuitDeSubject('subject= /C=AR/CN=facturador'), null);
  });

  test('no confunde otros numeros de 11 digitos con el CUIT', () => {
    assert.equal(cuitDeSubject('subject= /O=12345678901/CN=facturador'), null);
  });
});

describe('cuitDeCertificado', () => {
  test('lee el CUIT del serialNumber', () => {
    assert.equal(cuitDeCertificado(mio), MIO);
    assert.equal(cuitDeCertificado(ajeno), AJENO);
  });

  test('devuelve null si el subject no declara CUIT', () => {
    assert.equal(cuitDeCertificado(sinCuit), null);
  });
});

describe('verificarCuitDelCertificado', () => {
  test('pasa cuando el certificado es del emisor', () => {
    assert.doesNotThrow(() => verificarCuitDelCertificado(mio, MIO));
  });

  test('corta cuando el certificado es de otro CUIT', () => {
    // El caso que importa: el perfil de un emisor apuntando al .crt del otro.
    assert.throws(
      () => verificarCuitDelCertificado(ajeno, MIO, 'laura'),
      (e: Error) => {
        assert.match(e.message, /no es del emisor/);
        assert.match(e.message, /perfil "laura"/);
        assert.match(e.message, new RegExp(AJENO), 'tiene que decir de quien es el certificado');
        assert.match(e.message, new RegExp(MIO), 'y quien iba a facturar');
        assert.match(e.message, /No se envio nada a ARCA/);
        return true;
      },
    );
  });

  test('falla cerrada si no puede leer el CUIT del certificado', () => {
    // "No se pudo verificar" no es "esta bien".
    assert.throws(() => verificarCuitDelCertificado(sinCuit, MIO), /no declara un CUIT/);
  });

  test('falla cerrada si el archivo no es un certificado', () => {
    const basura = join(dir, 'basura.crt');
    writeFileSync(basura, 'esto no es un certificado');
    limpiarCacheDeCertificados();
    assert.throws(() => verificarCuitDelCertificado(basura, MIO), /No pude leer el CUIT/);
  });

  test('el CUIT del certificado se compara completo, no por prefijo', () => {
    assert.throws(() => verificarCuitDelCertificado(mio, MIO.slice(0, 10)), /no es del emisor/);
  });
});
