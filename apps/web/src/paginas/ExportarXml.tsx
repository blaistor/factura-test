import { useState } from 'react';
import { abrirArchivo } from '../api';
import { Alerta } from '../componentes';

/** Fecha de hoy en Paraguay, AAAA-MM-DD. */
const hoyPy = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);

/** Descarga de los XML de un período (conservación): documentos, transmisiones, eventos e inutilizaciones. */
export function ExportarXml() {
  const hoy = hoyPy();
  const [desde, setDesde] = useState(`${hoy.slice(0, 8)}01`);
  const [hasta, setHasta] = useState(hoy);
  const [msg, setMsg] = useState<{ tipo: 'ok' | 'err'; txt: string } | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const descargar = async () => {
    setMsg(null);
    setOcupado(true);
    try {
      await abrirArchivo(`/exportar/xml?desde=${desde}&hasta=${hasta}`, `XML_${desde}_a_${hasta}.zip`);
      setMsg({ tipo: 'ok', txt: 'ZIP descargado' });
    } catch (e) {
      setMsg({ tipo: 'err', txt: (e as Error).message });
    } finally {
      setOcupado(false);
    }
  };

  return (
    <div className="card">
      <h2>Conservación de XML</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        Descarga un ZIP con los XML del período: cada documento (XML vigente y respuesta de SIFEN), todas sus transmisiones
        (incluidas las rechazadas), las cancelaciones y las inutilizaciones, más un índice (indice.csv). Hasta 366 días por descarga.
      </p>
      {msg && <Alerta tipo={msg.tipo}>{msg.txt}</Alerta>}
      <div className="form-grid">
        <label className="f">Desde (fecha de emisión)<input type="date" value={desde} max={hasta} onChange={(e) => setDesde(e.target.value)} /></label>
        <label className="f">Hasta<input type="date" value={hasta} min={desde} onChange={(e) => setHasta(e.target.value)} /></label>
      </div>
      <div className="modal-pie">
        <button className="btn btn-primary" disabled={ocupado || !desde || !hasta || desde > hasta} onClick={descargar}>
          {ocupado ? 'Preparando…' : 'Descargar ZIP'}
        </button>
      </div>
    </div>
  );
}
