import {
  PERFIL_DEFAULT,
  existeConfig,
  fijarPerfil,
  guardarPerfilActivo,
  leerConfig,
  listarPerfiles,
  perfilActual,
  validarIdPerfil,
} from '../config.ts';
import { cmdSetup } from './setup.ts';
import { c, titulo, campo, exito, aviso, tabla } from '../ui.ts';

// Un perfil es un emisor. Ver el comentario de config.ts: lo que justifica que
// esto exista es que mezclar dos CUIT en una misma numeracion no se arregla.

/** Datos de cabecera de un perfil, leyendo su config. */
function resumen(id: string): { perfil: string; cuit: string; emisor: string } {
  const antes = perfilActual();
  try {
    fijarPerfil(id);
    if (!existeConfig()) return { perfil: id, cuit: '', emisor: '(sin configurar)' };
    const config = leerConfig();
    return { perfil: id, cuit: config.cuit, emisor: config.razonSocial || '(sin razon social)' };
  } finally {
    fijarPerfil(antes);
  }
}

export function cmdPerfilListar(): void {
  const ids = listarPerfiles();
  titulo('Perfiles');

  if (ids.length === 0) {
    aviso('No hay ningun perfil configurado todavia. Corre `arca setup`.');
    return;
  }

  const activo = perfilActual();
  tabla(
    ids.map((id) => {
      const r = resumen(id);
      return { '': id === activo ? '*' : '', perfil: r.perfil, cuit: r.cuit, emisor: r.emisor };
    }),
  );

  if (ids.length === 1) {
    console.log(c.dim('\n  Para agregar otro emisor: `arca perfil add <id>`'));
  } else {
    console.log(c.dim(`\n  El activo esta marcado con *. Para cambiarlo: \`arca perfil use <id>\``));
  }
}

export function cmdPerfilUsar(id: string): void {
  const limpio = validarIdPerfil(id);
  const ids = listarPerfiles();

  if (!ids.includes(limpio)) {
    const hay = ids.length > 0 ? `\nPerfiles configurados: ${ids.join(', ')}` : '';
    throw new Error(
      `No hay un perfil "${limpio}" configurado.${hay}\n` +
        `Para crearlo: \`arca perfil add ${limpio}\``,
    );
  }

  guardarPerfilActivo(limpio);
  const r = resumen(limpio);
  exito(`Perfil activo: ${limpio}`);
  campo('Emisor', r.emisor);
  campo('CUIT', r.cuit);
}

export async function cmdPerfilAgregar(id: string, opciones: { entorno?: string } = {}): Promise<void> {
  const limpio = validarIdPerfil(id);

  if (limpio === PERFIL_DEFAULT) {
    throw new Error(
      `"${PERFIL_DEFAULT}" es el perfil que ya existe, no se crea de nuevo.\n` +
        'Elegi otro nombre, por ejemplo el del emisor.',
    );
  }
  if (listarPerfiles().includes(limpio)) {
    throw new Error(`Ya existe un perfil "${limpio}". Para usarlo: \`arca perfil use ${limpio}\``);
  }

  // A partir de aca todo lo que el setup lea o escriba cae en el directorio del
  // perfil nuevo: la config, el certificado, la clave y los datos.
  fijarPerfil(limpio);
  titulo(`Perfil nuevo: ${limpio}`);
  console.log(
    c.dim(
      '  Este emisor necesita su propio certificado de ARCA, sus propias\n' +
        '  relaciones de clave fiscal (wsfe, wsfex, padron) y sus propios puntos\n' +
        '  de venta. No se puede reusar nada del otro CUIT.\n',
    ),
  );

  await cmdSetup(opciones);

  if (existeConfig()) {
    guardarPerfilActivo(limpio);
    console.log(c.dim(`\nPerfil activo: ${limpio}. Para volver al otro: \`arca perfil use ${PERFIL_DEFAULT}\``));
  }
}
