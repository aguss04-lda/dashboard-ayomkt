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

  const { action, name, ot } = req.body || {};

  if (action === 'create') {
    const itemName = String(ot?.ot || name || '').trim();
    if (!itemName) {
      return res.status(400).json({ error: 'Falta el nombre de la OT' });
    }

    try {
      const boardResult = await mondayFetch(`
        query {
          boards(ids: [18410545415]) {
            id
            name
            columns {
                id
                title
                type
                settings
            }
          }
        }
      `);

      const board = boardResult.data?.boards?.[0];
      if (!board) {
        return res.status(404).json({ error: 'No se encontró el tablero 18410545415' });
      }

      const columnMap = new Map((board.columns || []).map(column => [column.id, column]));

      const createResult = await mondayFetch(`
        mutation ($name: String!) {
          create_item(board_id: 18410545415, item_name: $name) {
            id
            name
          }
        }
      `, { name: itemName });

      const item = createResult.data?.create_item;
      if (!item?.id) {
        return res.status(502).json({ error: 'Monday no devolvió el ID del ítem creado' });
      }

      const updates = [];

      const fechaIngreso = ot?.fechaIngresoOT || ot?.fechaIngreso || ot?.fecha_ingreso_ot;
      if (fechaIngreso) {
        const date = String(fechaIngreso).slice(0, 10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          updates.push({
            columnId: 'date_mm2vmrax',
            columnName: 'Fecha ingreso OT',
            value: JSON.stringify({ date })
          });
        }
      }

      const estado = ot?.estado || 'Pendiente';
      updates.push({
        columnId: 'color_mm2v118c',
        columnName: 'Estado',
        value: JSON.stringify({ label: String(estado) })
      });

      let duracion = ot?.duracionPlanificacion ?? ot?.duracion ?? ot?.horas;
      if (duracion == null && Array.isArray(ot?.etapas)) {
        duracion = ot.etapas.reduce((sum, etapa) => sum + Number(etapa.hh || 0), 0);
      }
      if (duracion == null && ot?.areas && typeof ot.areas === 'object') {
        duracion = Object.values(ot.areas).reduce((sum, value) => sum + Number(value || 0), 0);
      }
      if (duracion != null && duracion !== '') {
        updates.push({
          columnId: 'duraci_n',
          columnName: 'Duración Planificación',
          value: String(duracion).replace(/[^0-9.,-]/g, '').replace(',', '.')
        });
      }

      const updatedColumns = [];
      const columnErrors = [];

      for (const update of updates) {
        const column = columnMap.get(update.columnId);
        if (!column) {
          columnErrors.push({ column: update.columnName, columnId: update.columnId, error: 'Columna no encontrada en el tablero' });
          continue;
        }

        try {
          await mondayFetch(`
            mutation ($itemId: ID!, $columnId: String!, $value: String!) {
              change_simple_column_value(
                board_id: 18410545415,
                item_id: $itemId,
                column_id: $columnId,
                value: $value
              ) { id }
            }
          `, {
            itemId: String(item.id),
            columnId: update.columnId,
            value: update.value
          });
          updatedColumns.push(update.columnName);
        } catch (error) {
          columnErrors.push({ column: update.columnName, columnId: update.columnId, error: error.message });
        }
      }

      const subitems = [];
      if (Array.isArray(ot?.etapas)) {
        for (const etapa of ot.etapas) {
          const nombreSubitem = String(etapa.areaId || etapa.area || 'Etapa').trim();
          const horasEstimadas = Number(etapa.hh || 0);

          try {
            const subitemResult = await mondayFetch(`
              mutation ($parentId: ID!, $itemName: String!) {
                create_subitem(parent_item_id: $parentId, item_name: $itemName) {
                  id
                  name
                }
              }
            `, {
              parentId: String(item.id),
              itemName: nombreSubitem
            });

            const subitem = subitemResult.data?.create_subitem;
            if (!subitem?.id) continue;

            await mondayFetch(`
              mutation ($itemId: ID!, $columnId: String!, $value: String!) {
                change_simple_column_value(
                  board_id: 18410545415,
                  item_id: $itemId,
                  column_id: $columnId,
                  value: $value
                ) { id }
              }
            `, {
              itemId: String(subitem.id),
              columnId: 'numeric_mm38bfgx',
              value: String(horasEstimadas)
            });

            subitems.push(subitem);
          } catch (error) {
            columnErrors.push({
              column: `Subelemento ${nombreSubitem}`,
              columnId: 'numeric_mm38bfgx',
              error: error.message
            });
          }
        }
      }

      return res.status(200).json({
        item,
        subitems,
        updatedColumns,
        columnErrors,
        board: board.name,
        lookupColumns: {
          cliente: 'lookup_mm2v7fh9',
          tipoElemento: 'lookup_mm2v87ck'
        }
      });
    } catch (error) {
      return res.status(500).json({ error: error.message || 'Error interno del backend' });
    }
  }

const query = `
  query {
    boards(ids: [18410545415]) {
      name
      columns {
        id
        title
        type
        settings
      }
      items_page(limit: 500) {
        items { id name column_values { id text value type } }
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
