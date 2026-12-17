import { input, select, confirm } from '@inquirer/prompts';
import { leerConfig, resolverEntorno, validarEmisor } from '../config.ts';
import * as padron from '../padron.ts';
import { buscarCliente, borrarCliente, guardarCliente, listarClientes, slug } from '../store.ts';
import { COND_IVA_RECEPTOR, TIPOS_DOC, TIPOS_EXPO, IDIOMAS } from '../tables.ts';
import { c, titulo, campo, exito, aviso, tabla, resumirError } from '../ui.ts';
import type { Cliente, ClienteExterior, ClienteNacional, Entorno } from '../types.ts';

export async function cmdClienteAgregar(opciones: { entorno?: string } = {}): Promise<void> {
  titulo('Nuevo cliente');

  const tipo = await select<'nacional' | 'exterior'>({
    message: 'Tipo de cliente',
    choices: [
      { name: 'Nacional — recibe facturas A, B o C', value: 'nacional' },
      { name: 'Del exterior — recibe facturas E', value: 'exterior' },
    ],
  });

  const nombre = await input({
    message: 'Nombre o razon social',
    validate: (v) => (v.trim().length > 0 ? true : 'No puede estar vacio'),
  });

  const idSugerido = slug(nombre);
  const id = await input({
    message: 'Identificador corto (para usar en la linea de comandos)',
    default: idSugerido,
    validate: (v) => {
      const s = v.trim();
      if (!/^[a-z0-9-]{2,32}$/.test(s)) return 'Minusculas, numeros y guiones; 2 a 32 caracteres';
      if (listarClientes().some((cl) => cl.id === s)) return 'Ya existe un cliente con ese identificador';
      return true;
    },
  });

  const cliente = tipo === 'nacional'
    ? await armarNacional(id.trim(), nombre.trim(), opciones.entorno)
    : await armarExterior(id.trim(), nombre.trim());

  guardarCliente(cliente);
  exito(`Cliente "${cliente.id}" guardado.`);
  mostrarCliente(cliente);
}

async function armarNacional(id: string, nombre: string, entorno?: string): Promise<ClienteNacional> {
  const docTipo = await select<number>({
    message: 'Tipo de documento',
    default: 80,
    choices: TIPOS_DOC.map((t) => ({ name: `${t.id} — ${t.desc}`, value: t.id })),
  });

  const docNro = await input({
    message: docTipo === 80 || docTipo === 86 ? 'CUIT/CUIL (11 digitos)' : 'Numero de documento',
    validate: (v) => {
      const s = v.trim().replace(/\D/g, '');
      if (docTipo === 99) return true;
      if ((docTipo === 80 || docTipo === 86) && !/^\d{11}$/.test(s)) return 'Tienen que ser 11 digitos';
      if (s.length === 0) return 'No puede estar vacio';
      return true;
    },
  });

  // Con un CUIT se puede consultar el padron y no adivinar la condicion frente
  // al IVA, que es el dato que la RG 5616 volvio obligatorio y cuyo error hace
  // que ARCA rechace el comprobante (validaciones 10243 y 10246).
  const delPadron = docTipo === 80 ? await consultarPadron(docNro.trim().replace(/\D/g, ''), entorno) : undefined;

  const condicionIvaReceptorId = await select<number>({
    message: 'Condicion frente al IVA (obligatoria por RG 5616)',
    default: delPadron?.condicionIvaReceptorId ?? 5,
    choices: COND_IVA_RECEPTOR.map((t) => ({
      name: `${t.id} — ${t.desc}${t.id === delPadron?.condicionIvaReceptorId ? c.verde('   ← según el padrón') : ''}`,
      value: t.id,
    })),
  });

  const domicilio = await input({
    message: 'Domicilio (opcional)',
    default: delPadron ? padron.domicilioCompleto(delPadron) : undefined,
  });
  const email = await input({ message: 'Email (opcional)' });

  return {
    id,
    tipo: 'nacional',
    nombre,
    docTipo,
    docNro: docNro.trim().replace(/\D/g, '') || '0',
    condicionIvaReceptorId,
    domicilio: domicilio.trim() || undefined,
    email: email.trim() || undefined,
  };
}

async function armarExterior(id: string, nombre: string): Promise<ClienteExterior> {
  console.log(
    c.dim(
      '\n  Los codigos de pais y de CUIT de pais salen de ARCA.\n' +
        '  Si no los sabes: `arca params paises` y `arca params cuit-paises`.\n',
    ),
  );

  const pais = await input({
    message: 'Codigo de pais de destino (ej. 212 = Estados Unidos)',
    validate: (v) => (/^\d{1,3}$/.test(v.trim()) ? true : 'Numero de hasta 3 digitos'),
  });

  // Son dos campos distintos del comprobante y Comprobantes en Linea informa
  // los dos, asi que esa es la opcion por defecto: la factura impresa sale con
  // las mismas dos lineas que la que emite ARCA.
  console.log(
    c.dim(
      `\n  Son dos datos distintos y el comprobante tiene un campo para cada uno:\n` +
        `    Id impositivo  la clave propia del comprador en su pais (EIN, VAT, RUT...)\n` +
        `    CUIT de pais   un generico de ARCA por pais y tipo de persona; no\n` +
        `                   identifica a este cliente sino a su categoria\n`,
    ),
  );
  const identificacion = await select<'cuit' | 'impositivo' | 'ambos'>({
    message: 'Como se identifica al cliente?',
    default: 'ambos',
    choices: [
      { name: 'Las dos cosas (es lo que manda Comprobantes en Linea)', value: 'ambos' },
      { name: 'Solo la clave impositiva propia (VAT, EIN, RUT, CNPJ...)', value: 'impositivo' },
      { name: 'Solo el CUIT de pais (el generico que publica ARCA)', value: 'cuit' },
    ],
  });

  let idImpositivo: string | undefined;
  let cuitPaisCliente: string | undefined;

  if (identificacion === 'impositivo' || identificacion === 'ambos') {
    const v = await input({
      message: 'Clave de identificacion tributaria del comprador (hasta 50 caracteres)',
      validate: (s) => (s.trim().length > 0 && s.trim().length <= 50 ? true : 'Entre 1 y 50 caracteres'),
    });
    idImpositivo = v.trim();
  }
  if (identificacion === 'cuit' || identificacion === 'ambos') {
    const v = await input({
      message: 'CUIT de pais (11 digitos, ver `arca params cuit-paises`)',
      validate: (s) => (/^\d{11}$/.test(s.trim()) ? true : 'Tienen que ser 11 digitos'),
    });
    cuitPaisCliente = v.trim();
  }

  const domicilio = await input({
    message: 'Domicilio comercial del cliente (obligatorio en WSFEX)',
    validate: (v) => (v.trim().length > 0 && v.trim().length <= 300 ? true : 'Entre 1 y 300 caracteres'),
  });

  const email = await input({ message: 'Email (opcional)' });

  const tipoExpo = await select<1 | 2 | 4>({
    message: 'Tipo de exportacion habitual para este cliente',
    default: 2,
    choices: TIPOS_EXPO.map((t) => ({ name: `${t.id} — ${t.desc}`, value: t.id as 1 | 2 | 4 })),
  });

  const moneda = await input({ message: 'Moneda habitual (codigo ARCA, ej. DOL)', default: 'DOL' });

  const idiomaCbte = await select<1 | 2 | 3>({
    message: 'Idioma del comprobante',
    default: 2,
    choices: IDIOMAS.map((i) => ({ name: `${i.id} — ${i.desc}`, value: i.id as 1 | 2 | 3 })),
  });

  const formaPago = await input({
    message: 'Forma de pago habitual (texto libre, obligatoria en factura E)',
    default: tipoExpo === 2 ? 'Transferencia bancaria' : '',
  });

  const incoterms =
    tipoExpo === 1
      ? (
          await input({
            message: 'Incoterm habitual (ej. FOB, CIF — ver `arca params incoterms`)',
            validate: (v) => (v.trim().length > 0 ? true : 'Obligatorio para exportacion de bienes'),
          })
        ).trim().toUpperCase()
      : undefined;

  return {
    id,
    tipo: 'exterior',
    nombre,
    pais: Number(pais),
    cuitPaisCliente,
    idImpositivo,
    domicilio: domicilio.trim(),
    email: email.trim() || undefined,
    defaults: {
      tipoExpo,
      moneda: moneda.trim().toUpperCase() || 'DOL',
      idiomaCbte,
      formaPago: formaPago.trim() || undefined,
      incoterms,
    },
  };
}

/**
 * Consulta el padron para precargar los datos del cliente.
 *
 * Nunca bloquea el alta: si no hay configuracion, no se autorizó el servicio o
 * ARCA no responde, se avisa y se sigue cargando a mano.
 */
async function consultarPadron(
  cuit: string,
  entornoPedido?: string,
): Promise<padron.DatosPadron | undefined> {
  if (!/^\d{11}$/.test(cuit)) return undefined;
  // Se resuelve afuera del try para que el aviso del catch hable del entorno
  // que se iba a usar de verdad, incluso si la consulta fallo despues.
  let entorno: Entorno | undefined;
  try {
    const config = leerConfig();
    entorno = resolverEntorno(config, entornoPedido);
    validarEmisor(config, entorno);
    const d = await padron.consultar({ config, entorno }, cuit);
    console.log(
      `  ${c.verde('✓')} Padrón: ${c.bold(d.nombre)} — ${d.condicionIva}` +
        (d.estadoClave && d.estadoClave !== 'ACTIVO' ? c.amarillo(`  (clave ${d.estadoClave})`) : ''),
    );
    return d;
  } catch (e) {
    const detalle = resumirError(e);
    aviso(
      entorno === 'homologacion'
        ? `El padrón de homologación solo conoce los CUITs de prueba que publica ARCA,\n` +
            `  así que un CUIT real no va a aparecer. Cargá los datos a mano.\n` +
            c.dim(`  Detalle: ${detalle}`)
        : `No pude consultar el padrón (${detalle}).\n` +
            `  Cargá los datos a mano. Para usarlo, autorizá el servicio ` +
            `${c.bold('ws_sr_constancia_inscripcion')} en el Administrador de Relaciones.`,
    );
    return undefined;
  }
}

export function cmdClienteListar(opciones: { tipo?: string } = {}): void {
  let clientes = listarClientes();
  if (opciones.tipo) {
    const t = opciones.tipo.toLowerCase();
    clientes = clientes.filter((cl) => cl.tipo.startsWith(t));
  }
  titulo(`Clientes (${clientes.length})`);
  tabla(
    clientes.map((cl) => ({
      id: cl.id,
      nombre: cl.nombre,
      tipo: cl.tipo,
      identificacion:
        cl.tipo === 'nacional'
          ? `${TIPOS_DOC.find((t) => t.id === cl.docTipo)?.desc ?? cl.docTipo} ${cl.docNro}`
          : (cl.idImpositivo ?? cl.cuitPaisCliente ?? ''),
      detalle:
        cl.tipo === 'nacional'
          ? (COND_IVA_RECEPTOR.find((t) => t.id === cl.condicionIvaReceptorId)?.desc ?? '')
          : `pais ${cl.pais}`,
    })),
    ['id', 'nombre', 'tipo', 'identificacion', 'detalle'],
  );
}

export function mostrarCliente(cl: Cliente): void {
  titulo(`${cl.nombre} (${cl.id})`);
  campo('Tipo', cl.tipo);
  if (cl.tipo === 'nacional') {
    campo('Documento', `${TIPOS_DOC.find((t) => t.id === cl.docTipo)?.desc ?? cl.docTipo} ${cl.docNro}`);
    campo('Condicion IVA', `${cl.condicionIvaReceptorId} — ${COND_IVA_RECEPTOR.find((t) => t.id === cl.condicionIvaReceptorId)?.desc ?? '?'}`);
    if (cl.domicilio) campo('Domicilio', cl.domicilio);
  } else {
    campo('Pais (Dst_cmp)', cl.pais);
    if (cl.idImpositivo) campo('Id impositivo', cl.idImpositivo);
    if (cl.cuitPaisCliente) campo('CUIT pais', cl.cuitPaisCliente);
    campo('Domicilio', cl.domicilio);
    if (cl.defaults?.tipoExpo) {
      campo('Tipo exportacion', `${cl.defaults.tipoExpo} — ${TIPOS_EXPO.find((t) => t.id === cl.defaults?.tipoExpo)?.desc ?? ''}`);
    }
    if (cl.defaults?.moneda) campo('Moneda', cl.defaults.moneda);
    if (cl.defaults?.incoterms) campo('Incoterms', cl.defaults.incoterms);
    if (cl.defaults?.formaPago) campo('Forma de pago', cl.defaults.formaPago);
  }
  if (cl.email) campo('Email', cl.email);
}

export function cmdClienteVer(id: string): void {
  const cl = buscarCliente(id);
  if (!cl) {
    aviso(`No encontre el cliente "${id}". Ver \`arca cliente list\`.`);
    process.exitCode = 1;
    return;
  }
  mostrarCliente(cl);
}

export async function cmdClienteBorrar(id: string, opciones: { si?: boolean } = {}): Promise<void> {
  const cl = buscarCliente(id);
  if (!cl) {
    aviso(`No encontre el cliente "${id}".`);
    process.exitCode = 1;
    return;
  }
  mostrarCliente(cl);
  const ok = opciones.si || (await confirm({ message: `Borrar "${cl.nombre}"?`, default: false }));
  if (!ok) {
    console.log('Cancelado.');
    return;
  }
  borrarCliente(cl.id);
  exito(`Cliente "${cl.id}" borrado. Los comprobantes ya emitidos no se tocan.`);
}
