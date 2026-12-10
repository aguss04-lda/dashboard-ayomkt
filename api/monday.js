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

  const normalize = value => String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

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
            columns { id title type }
          }
        }
      `);

      const board = boardResult.data?.boards?.[0];
      if (!board) {
        return res.status(404).json({ error: 'No se encontró el tablero 18410545415' });
      }

      const findColumn = (...terms) => board.columns.find(column => {
        const title = normalize(column.title);
        return terms.some(term => title.includes(normalize(term)));
      });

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
      const addTextUpdate = (column, value) => {
        if (!column || value == null || value === '') return;
        updates.push({ column, value: JSON.stringify({ text: String(value) }) });
      };
      const addDateUpdate = (column, value) => {
        if (!column || !value) return;
        const date = String(value).slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
        updates.push({ column, value: JSON.stringify({ date }) });
      };
      const addStatusUpdate = (column, value) => {
        if (!column || value == null || value === '') return;
        updates.push({ column, value: JSON.stringify({ label: String(value) }) });
      };
      const addNumberUpdate = (column, value) => {
        if (!column || value == null || value === '') return;
        updates.push({ column, value: JSON.stringify({ number: String(value) }) });
      };

      const colIngreso = findColumn('fecha ingreso ot', 'fecha de ingreso', 'fecha ingreso');
      const colEstado = findColumn('estado');
      const colDuracion = findColumn('duracion planificacion', 'duración planificación', 'duracion planificada', 'duración planificada');
      const colCliente = findColumn('cliente');
      const colTipo = findColumn('tipo elemento', 'tipo de elemento', 'tipo entrega');

      addDateUpdate(colIngreso, ot?.fechaIngreso);
      addStatusUpdate(colEstado, ot?.estado);

      let horas = ot?.horas;
      if (horas == null && Array.isArray(ot?.etapas)) {
        horas = ot.etapas.reduce((sum, etapa) => sum + Number(etapa.hh || 0), 0);
      }
      if (horas == null && ot?.areas && typeof ot.areas === 'object') {
        horas = Object.values(ot.areas).reduce((sum, value) => sum + Number(value || 0), 0);
      }
      if (colDuracion && colDuracion.type === 'numbers') {
        addNumberUpdate(colDuracion, horas);
      } else {
        addTextUpdate(colDuracion, horas == null ? '' : `${horas}h`);
      }

      addTextUpdate(colCliente, ot?.cliente);
      addStatusUpdate(colTipo, ot?.tipoEntrega || ot?.tipoElemento);

      const updatedColumns = [];
      for (const update of updates) {
        try {
          await mondayFetch(`
            mutation ($itemId: ID!, $columnId: String!, $value: JSON!) {
              change_simple_column_value(
                board_id: 18410545415,
                item_id: $itemId,
                column_id: $columnId,
                value: $value
              ) { id }
            }
          `, {
            itemId: String(item.id),
            columnId: update.column.id,
            value: update.value
          });
          updatedColumns.push(update.column.title);
        } catch (error) {
          // Continúa con las demás columnas; el error individual no bloquea la OT.
        }
      }

      const subitems = [];
      if (Array.isArray(ot?.etapas)) {
        for (const etapa of ot.etapas) {
          const nameSubitem = [
            etapa.areaId || etapa.area || 'Etapa',
            `${etapa.hh || 0}h`,
            etapa.estado || 'Pendiente',
            etapa.responsable ? `Responsable: ${etapa.responsable}` : ''
          ].filter(Boolean).join(' · ');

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
              itemName: nameSubitem
            });
            if (subitemResult.data?.create_subitem) {
              subitems.push(subitemResult.data.create_subitem);
            }
          } catch (_) {}
        }
      }

      return res.status(200).json({
        item,
        subitems,
        updatedColumns,
        board: board.name
      });
    } catch (error) {
      return res.status(500).json({ error: error.message || 'Error interno del backend' });
    }
  }

  const query = `
    query {
      boards(ids: [18410545415]) {
        name
        columns { id title type }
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
