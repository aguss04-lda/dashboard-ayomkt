export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método no permitido' });
  }

  const token = process.env.MONDAY_TOKEN;
  if (!token) {
    return res.status(500).json({ error: 'Falta configurar MONDAY_TOKEN en Vercel' });
  }

  const mondayFetch = async (query, variables = {}) => {
    const response = await fetch('https://api.monday.com/v2', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': token
      },
      body: JSON.stringify({ query, variables })
    });

    const data = await response.json();
    if (!response.ok || data.errors) {
      throw new Error(data.errors ? JSON.stringify(data.errors) : 'Monday rechazó la solicitud');
    }
    return data;
  };

  const normalizar = value => String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

  const { action, name, ot } = req.body || {};

  if (action === 'create') {
    const nombreOT = String(ot?.ot || name || '').trim();
    if (!nombreOT) {
      return res.status(400).json({ error: 'Falta el nombre de la OT' });
    }

    try {
      const boardData = await mondayFetch(`
        query {
          boards(ids: [18410545415]) {
            id
            name
            columns { id title type }
          }
        }
      `);

      const board = boardData.data?.boards?.[0];
      if (!board) {
        return res.status(404).json({ error: 'No se encontró el tablero 18410545415' });
      }

      const columnas = board.columns || [];
      const buscarColumna = (...terminos) => columnas.find(columna => {
        const titulo = normalizar(columna.title);
        return terminos.some(termino => titulo.includes(normalizar(termino)));
      });

      const colProyecto = buscarColumna('nombre del proyecto', 'proyecto');
      const colCliente = buscarColumna('cliente');
      const colEstado = buscarColumna('estado');
      const colPrioridad = buscarColumna('prioridad');
      const colAvance = buscarColumna('avance', 'progreso');
      const colInicio = buscarColumna('fecha inicio', 'fecha gantt');
      const colIngreso = buscarColumna('fecha de ingreso', 'fecha ingreso');
      const colEntrega = buscarColumna('fecha entrega', 'entrega');
      const colTipo = buscarColumna('tipo de elemento', 'tipo entrega');
      const colHoras = buscarColumna('duracion planificada', 'hh estimada', 'horas');
      const colNotas = buscarColumna('comentario', 'nota', 'observacion');
      const colMateriales = buscarColumna('material');
      const colComercial = buscarColumna('comercial');
      const colArea = buscarColumna('area');
      const colPendiente = buscarColumna('pendiente');
      const colFlujo = buscarColumna('flow proyecto', 'flujo proyecto');

      const valores = {};

      if (colProyecto && ot?.proyecto) valores[colProyecto.id] = { text: String(ot.proyecto) };
      if (colCliente && ot?.cliente) valores[colCliente.id] = { text: String(ot.cliente) };
      if (colEstado && ot?.estado) valores[colEstado.id] = { label: String(ot.estado) };
      if (colPrioridad && ot?.prioridad) valores[colPrioridad.id] = { label: String(ot.prioridad) };
      if (colAvance && ot?.avance != null) valores[colAvance.id] = { number: String(ot.avance) };
      if (colInicio && ot?.fechaInicio) valores[colInicio.id] = { date: ot.fechaInicio };
      if (colIngreso && ot?.fechaIngreso) valores[colIngreso.id] = { date: ot.fechaIngreso };
      if (colEntrega && ot?.fechaEntrega) valores[colEntrega.id] = { date: ot.fechaEntrega };
      if (colTipo && ot?.tipoEntrega) valores[colTipo.id] = { text: String(ot.tipoEntrega) };
      if (colHoras && ot?.horas != null) valores[colHoras.id] = { number: String(ot.horas) };
      if (colNotas && ot?.notas) valores[colNotas.id] = { text: String(ot.notas) };
      if (colMateriales && ot?.materiales) valores[colMateriales.id] = { text: String(ot.materiales) };
      if (colPendiente) valores[colPendiente.id] = { checked: Boolean(ot?.pendienteProgramacion) };

      if (colArea && ot?.areas) {
        const textoAreas = Object.entries(ot.areas)
          .map(([area, horas]) => `${area}: ${horas}h`)
          .join(' | ');
        if (textoAreas) valores[colArea.id] = { text: textoAreas };
      }

      if (colFlujo && Array.isArray(ot?.etapas)) {
        const flujo = ot.etapas.map(etapa => `${etapa.areaId || 'Etapa'}: ${etapa.hh || 0}h`).join(' | ');
        if (flujo) valores[colFlujo.id] = { text: flujo };
      }

      let item;
      let datosEnviados = true;

      const mutationCrear = async (columnValues) => mondayFetch(`
        mutation ($name: String!, $columnValues: JSON!) {
          create_item(
            board_id: 18410545415,
            item_name: $name,
            column_values: $columnValues
          ) {
            id
            name
          }
        }
      `, {
        name: nombreOT,
        columnValues: JSON.stringify(columnValues)
      });

      try {
        const result = await mutationCrear(valores);
        item = result.data?.create_item;
      } catch (error) {
        // Reintenta sin columnas tipo status/prioridad si el nombre de una etiqueta no existe.
        const valoresCompatibles = { ...valores };
        if (colEstado) delete valoresCompatibles[colEstado.id];
        if (colPrioridad) delete valoresCompatibles[colPrioridad.id];

        try {
          const result = await mutationCrear(valoresCompatibles);
          item = result.data?.create_item;
          datosEnviados = Object.keys(valoresCompatibles).length > 0;
        } catch (_) {
          const result = await mutationCrear({});
          item = result.data?.create_item;
          datosEnviados = false;
        }
      }

      if (!item?.id) {
        return res.status(502).json({ error: 'Monday creó una respuesta sin ID de ítem' });
      }

      const subitems = [];
      if (Array.isArray(ot?.etapas)) {
        for (const etapa of ot.etapas) {
          const nombreSubitem = [
            etapa.areaId || 'Etapa',
            `${etapa.hh || 0}h`,
            etapa.estado || 'Pendiente',
            etapa.responsable ? `Responsable: ${etapa.responsable}` : ''
          ].filter(Boolean).join(' · ');

          try {
            const subitemData = await mondayFetch(`
              mutation ($parentId: ID!, $itemName: String!) {
                create_subitem(
                  parent_item_id: $parentId,
                  item_name: $itemName
                ) {
                  id
                  name
                }
              }
            `, {
              parentId: String(item.id),
              itemName: nombreSubitem
            });

            if (subitemData.data?.create_subitem) {
              subitems.push(subitemData.data.create_subitem);
            }
          } catch (_) {
            // Una etapa individual no impide guardar la OT principal.
          }
        }
      }

      return res.status(200).json({
        item,
        subitems,
        datosEnviados,
        board: board.name
      });
    } catch (error) {
      return res.status(500).json({
        error: error.message || 'Error interno del backend'
      });
    }
  }

  // Consulta de diagnóstico / compatibilidad
  const query = `
    query {
      boards(ids: [18410545415]) {
        name
        columns { id title type }
        items_page(limit: 500) {
          items {
            id
            name
            column_values { id text value type }
          }
        }
      }
    }
  `;

  try {
    const data = await mondayFetch(query);
    const board = data.data?.boards?.[0];
    if (!board) return res.status(404).json({ error: 'No se encontró el tablero' });

    return res.status(200).json({
      board: board.name,
      columns: board.columns,
      items: board.items_page.items
    });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Error interno del backend' });
  }
}
