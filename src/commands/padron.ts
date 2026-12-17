import { leerConfig, resolverEntorno, validarEmisor } from '../config.ts';
import * as padron from '../padron.ts';
import { c, titulo, campo, tabla, aviso } from '../ui.ts';

/** `arca padron <cuit>`: constancia de inscripción de un CUIT. */
export async function cmdPadron(cuit: string, opciones: { entorno?: string } = {}): Promise<void> {
  const config = leerConfig();
  const entorno = resolverEntorno(config, opciones.entorno);
  validarEmisor(config, entorno);

  const d = await padron.consultar({ config, entorno }, cuit);

  titulo(`${d.nombre}  ${c.dim(`(${d.cuit})`)}`);
  const ANCHO = 24;
  campo('Tipo de persona', d.tipoPersona || '-', ANCHO);
  campo('Estado de la clave', d.estadoClave === 'ACTIVO' ? c.verde(d.estadoClave) : c.amarillo(d.estadoClave || '-'), ANCHO);
  campo('Domicilio fiscal', padron.domicilioCompleto(d) || '-', ANCHO);
  campo('Condición frente al IVA', c.bold(d.condicionIva), ANCHO);
  campo('CondicionIVAReceptorId', `${d.condicionIvaReceptorId}  ${c.dim('(el que viaja en el comprobante)')}`, ANCHO);

  if (d.impuestos.length > 0) {
    titulo('Impuestos');
    tabla(d.impuestos.map((i) => ({ id: i.id, descripcion: i.descripcion })));
  }
  if (d.actividades.length > 0) {
    titulo('Actividades');
    tabla(d.actividades.map((a) => ({ id: a.id, descripcion: a.descripcion })));
  }
  if (d.sinDatosImpositivos) {
    aviso(
      'El padrón no devolvió impuestos ni monotributo para este CUIT. La condición ' +
        'frente al IVA quedó en "Consumidor Final" por descarte: verificala.',
    );
  }
}
