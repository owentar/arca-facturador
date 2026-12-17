import { test, describe, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  PERFIL_DEFAULT,
  dirCerts,
  dirConfig,
  dirDatos,
  dirDatosRaiz,
  fijarPerfil,
  guardarPerfilActivo,
  listarPerfiles,
  perfilActual,
  resolverPerfil,
  rutaConfig,
  validarIdPerfil,
} from '../src/config.ts';

const raiz = mkdtempSync(join(tmpdir(), 'arca-perfil-'));
const config = join(raiz, 'config');
const datos = join(raiz, 'datos');
process.env.XDG_CONFIG_HOME = config;
process.env.XDG_DATA_HOME = datos;

const base = join(config, 'arca-facturador');

after(() => rmSync(raiz, { recursive: true, force: true }));

beforeEach(() => {
  rmSync(base, { recursive: true, force: true });
  rmSync(join(datos, 'arca-facturador'), { recursive: true, force: true });
  delete process.env.ARCA_PERFIL;
  fijarPerfil(PERFIL_DEFAULT);
});

function configDe(...tramos: string[]): void {
  const dir = join(base, ...tramos);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.json'), '{"cuit":"20111111112"}');
}

describe('rutas por perfil', () => {
  test('el perfil default usa las rutas historicas, sin subdirectorio', () => {
    // Regresion: una instalacion que existia antes de que hubiera perfiles
    // tiene que seguir encontrando su config y sus comprobantes donde estan.
    assert.equal(dirConfig(), base);
    assert.equal(rutaConfig(), join(base, 'config.json'));
    assert.equal(dirCerts(), join(base, 'certs'));
    assert.equal(dirDatosRaiz(), join(datos, 'arca-facturador'));
    assert.equal(dirDatos('produccion'), join(datos, 'arca-facturador', 'produccion'));
  });

  test('un perfil nombrado cuelga de perfiles/<id> en config y en datos', () => {
    fijarPerfil('laura');
    assert.equal(dirConfig(), join(base, 'perfiles', 'laura'));
    assert.equal(rutaConfig(), join(base, 'perfiles', 'laura', 'config.json'));
    assert.equal(dirCerts(), join(base, 'perfiles', 'laura', 'certs'));
    assert.equal(dirDatosRaiz(), join(datos, 'arca-facturador', 'perfiles', 'laura'));
  });

  test('dos perfiles no comparten ninguna ruta', () => {
    fijarPerfil('uno');
    const a = [dirConfig(), dirCerts(), dirDatosRaiz(), dirDatos('produccion')];
    fijarPerfil('dos');
    const b = [dirConfig(), dirCerts(), dirDatosRaiz(), dirDatos('produccion')];
    for (const [i, ruta] of a.entries()) assert.notEqual(ruta, b[i]);
  });

  test('la numeracion sigue separada por entorno dentro de un perfil', () => {
    fijarPerfil('laura');
    assert.notEqual(dirDatos('homologacion'), dirDatos('produccion'));
  });
});

describe('validarIdPerfil', () => {
  test('normaliza a minusculas y recorta', () => {
    assert.equal(validarIdPerfil('  Laura  '), 'laura');
  });

  test('acepta guiones y numeros', () => {
    assert.equal(validarIdPerfil('laura-2'), 'laura-2');
  });

  test('rechaza lo que podria escapar del directorio', () => {
    // El id se pega a una ruta, asi que esto no es cosmetico.
    for (const malo of ['..', '../otro', 'a/b', '.oculto', '-arranca', '', '   ', 'con espacio']) {
      assert.throws(() => validarIdPerfil(malo), /Perfil invalido/, `deberia rechazar ${JSON.stringify(malo)}`);
    }
  });

  test('rechaza nombres demasiado largos', () => {
    assert.throws(() => validarIdPerfil('a'.repeat(33)), /Perfil invalido/);
  });
});

describe('resolverPerfil', () => {
  test('sin nada configurado devuelve el default', () => {
    assert.equal(resolverPerfil(), PERFIL_DEFAULT);
  });

  test('la bandera gana sobre la variable de entorno y sobre lo guardado', () => {
    process.env.ARCA_PERFIL = 'delentorno';
    guardarPerfilActivo('guardado');
    assert.equal(resolverPerfil('delabandera'), 'delabandera');
  });

  test('la variable de entorno gana sobre lo guardado', () => {
    process.env.ARCA_PERFIL = 'delentorno';
    guardarPerfilActivo('guardado');
    assert.equal(resolverPerfil(), 'delentorno');
  });

  test('lo guardado manda cuando no hay bandera ni variable', () => {
    guardarPerfilActivo('laura');
    assert.equal(resolverPerfil(), 'laura');
  });

  test('valida igual lo que viene de la variable de entorno', () => {
    process.env.ARCA_PERFIL = '../fuga';
    assert.throws(() => resolverPerfil(), /Perfil invalido/);
  });

  test('un perfil.json corrupto no voltea el comando', () => {
    mkdirSync(base, { recursive: true });
    writeFileSync(join(base, 'perfil.json'), 'no es json');
    assert.equal(resolverPerfil(), PERFIL_DEFAULT);
  });
});

describe('listarPerfiles', () => {
  test('vacio cuando no hay ninguna config', () => {
    assert.deepEqual(listarPerfiles(), []);
  });

  test('incluye el default solo si hay config en la raiz', () => {
    configDe();
    assert.deepEqual(listarPerfiles(), [PERFIL_DEFAULT]);
  });

  test('lista los nombrados junto al default', () => {
    configDe();
    configDe('perfiles', 'laura');
    assert.deepEqual(listarPerfiles().sort(), [PERFIL_DEFAULT, 'laura']);
  });

  test('ignora el directorio de un perfil que todavia no completo el setup', () => {
    configDe();
    mkdirSync(join(base, 'perfiles', 'amedias', 'certs'), { recursive: true });
    assert.deepEqual(listarPerfiles(), [PERFIL_DEFAULT]);
  });
});

describe('fijarPerfil', () => {
  test('cambia el perfil activo y lo valida', () => {
    fijarPerfil('Laura');
    assert.equal(perfilActual(), 'laura');
    assert.throws(() => fijarPerfil('../x'), /Perfil invalido/);
    assert.equal(perfilActual(), 'laura', 'un id invalido no debe cambiar el activo');
  });
});

describe('banderaPerfil (los comandos que el setup imprime)', () => {
  // Las instrucciones de ARCA se siguen en varias sesiones: entre que se genera
  // el CSR y que vuelve con el .crt pueden pasar dias, y en el medio el perfil
  // activo lo pudo haber cambiado la otra persona que usa la maquina. Por eso
  // los comandos impresos tienen que decir a que emisor corresponden.
  test('vacia en el perfil default, para no ensuciar el caso de un solo emisor', async () => {
    const { banderaPerfil } = await import('../src/commands/setup.ts');
    fijarPerfil(PERFIL_DEFAULT);
    assert.equal(banderaPerfil(), '');
  });

  test('lleva --perfil en los demas perfiles', async () => {
    const { banderaPerfil } = await import('../src/commands/setup.ts');
    fijarPerfil('laura');
    assert.equal(banderaPerfil(), ' --perfil laura');
  });
});
