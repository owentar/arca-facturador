import { test, describe, beforeEach, afterEach } from 'node:test';
import { CIFRADOS_ARCA } from '../src/tls.ts';
import { resumirError } from '../src/ui.ts';
import assert from 'node:assert/strict';
import { llamarSoap, esc, tag, comoArray } from '../src/soap.ts';

// Captura el XML que se manda, sin salir a la red.
let enviado = '';
const fetchReal = globalThis.fetch;

function respuestaVacia(metodo: string): Response {
  return new Response(
    '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">' +
      `<soap:Body><${metodo}Response/></soap:Body></soap:Envelope>`,
    { status: 200 },
  );
}

beforeEach(() => {
  globalThis.fetch = (async (_u: string, o: { body: string }) => {
    enviado = o.body;
    return respuestaVacia('m');
  }) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = fetchReal;
});

describe('forma del sobre SOAP', () => {
  // La distincion no es cosmetica: define en que namespace quedan los hijos.
  // WSFEv1 y WSFEX los quieren dentro del namespace (elementFormDefault
  // "qualified"); el padron los quiere sin namespace ("unqualified"), y
  // mandarlos mal da "Unmarshalling Error: unexpected element".

  test('sin prefijo declara xmlns por defecto: los hijos heredan el namespace', async () => {
    await llamarSoap({ url: 'https://x.test', metodo: 'm', namespace: 'http://ns/', cuerpo: '<a>1</a>' });
    assert.match(enviado, /<m xmlns="http:\/\/ns\/"><a>1<\/a><\/m>/);
  });

  test('con prefijo el namespace queda solo en el metodo: los hijos van sin namespace', async () => {
    await llamarSoap({
      url: 'https://x.test', metodo: 'm', namespace: 'http://ns/', prefijo: 'a5', cuerpo: '<a>1</a>',
    });
    assert.match(enviado, /<a5:m xmlns:a5="http:\/\/ns\/"><a>1<\/a><\/a5:m>/);
    // Lo importante: el hijo no queda bajo ningun xmlns por defecto.
    assert.doesNotMatch(enviado, /<m xmlns=/);
  });

  test('siempre manda un sobre SOAP 1.1 bien formado', async () => {
    await llamarSoap({ url: 'https://x.test', metodo: 'm', namespace: 'http://ns/', cuerpo: '' });
    assert.ok(enviado.startsWith('<?xml version="1.0" encoding="utf-8"?>'));
    assert.match(enviado, /<soap:Envelope[^>]*xmlns:soap="http:\/\/schemas\.xmlsoap\.org\/soap\/envelope\/"/);
    assert.match(enviado, /<soap:Body>.*<\/soap:Body><\/soap:Envelope>$/s);
  });
});

describe('errores de red', () => {
  test('reporta la causa real y no solo "fetch failed"', async () => {
    globalThis.fetch = (async () => {
      const e = new Error('fetch failed');
      (e as Error & { cause?: unknown }).cause = { code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND x.test' };
      throw e;
    }) as unknown as typeof fetch;

    await assert.rejects(
      () => llamarSoap({ url: 'https://x.test', metodo: 'm', namespace: 'http://ns/', cuerpo: '' }),
      (e: Error) => {
        assert.match(e.message, /ENOTFOUND/);
        assert.match(e.message, /no resuelve/);
        assert.doesNotMatch(e.message, /^fetch failed$/);
        return true;
      },
    );
  });
});

describe('helpers', () => {
  test('esc escapa los cinco caracteres de XML', () => {
    assert.equal(esc(`<a href="x">&'`), '&lt;a href=&quot;x&quot;&gt;&amp;&apos;');
  });

  test('tag omite vacios pero conserva el cero', () => {
    assert.equal(tag('X', ''), '');
    assert.equal(tag('X', null), '');
    assert.equal(tag('X', 0), '<X>0</X>');
  });

  test('comoArray normaliza el elemento unico que el parser colapsa', () => {
    assert.deepEqual(comoArray({ a: 1 }), [{ a: 1 }]);
    assert.deepEqual(comoArray([{ a: 1 }]), [{ a: 1 }]);
    assert.deepEqual(comoArray(undefined), []);
    assert.deepEqual(comoArray(''), []);
  });
});

describe('cifrados TLS', () => {
  test('importar soap deja la lista en ECDHE', async () => {
    // Regresion: los servidores de produccion de ARCA negocian DHE de 1024 bits
    // y OpenSSL 3 corta con ERR_SSL_DH_KEY_TOO_SMALL. Soportan ECDHE, asi que
    // se fuerza eso en vez de bajar el nivel de seguridad.
    const tls = await import('node:tls');
    await import('../src/soap.ts');
    assert.equal(tls.default.DEFAULT_CIPHERS, CIFRADOS_ARCA);
  });

  test('no deja pasar DHE ni RSA estatico', () => {
    assert.doesNotMatch(CIFRADOS_ARCA, /DHE-RSA|^DEFAULT|SECLEVEL/);
    assert.match(CIFRADOS_ARCA, /ECDHE/);
  });
});

describe('resumirError', () => {
  test('conserva el detalle que ARCA pone despues del encabezado', () => {
    // Regresion: quedarse con la primera linea dejaba "No se pudo leer la tabla
    // FEParamGetPtosVenta:" y tiraba el motivo, que es lo unico que importa.
    const e = new Error('No se pudo leer la tabla FEParamGetPtosVenta:\n  [602] Sin Resultados');
    assert.equal(resumirError(e), 'No se pudo leer la tabla FEParamGetPtosVenta: [602] Sin Resultados');
  });

  test('deja una sola linea', () => {
    const e = new Error('uno\n\n  dos  \n tres');
    assert.doesNotMatch(resumirError(e), /\n/);
    assert.equal(resumirError(e), 'uno dos tres');
  });

  test('aguanta lo que no es un Error', () => {
    assert.equal(resumirError('texto pelado'), 'texto pelado');
    assert.equal(resumirError(undefined), 'undefined');
  });
});
