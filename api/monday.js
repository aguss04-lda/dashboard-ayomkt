export default async function handler(req, res) {
    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Método no permitido' });
    }

    const token = process.env.MONDAY_TOKEN;

    if (!token) {
        return res.status(500).json({
            error: 'Falta configurar MONDAY_TOKEN en Vercel'
        });
    }

        const { action, name } = req.body || {};

    if (action === 'create') {
        if (!name || typeof name !== 'string') {
            return res.status(400).json({ error: 'Falta el nombre de la OT' });
        }

        const mutation = `
            mutation ($name: String!) {
                create_item(
                    board_id: 18410545415,
                    item_name: $name
                ) {
                    id
                    name
                }
            }
        `;

        try {
            const response = await fetch('https://api.monday.com/v2', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': token
                },
                body: JSON.stringify({
                    query: mutation,
                    variables: { name }
                })
            });

            const data = await response.json();

            if (!response.ok || data.errors) {
                return res.status(502).json({
                    error: data.errors
                        ? JSON.stringify(data.errors)
                        : 'Monday rechazó la creación'
                });
            }

            return res.status(200).json({
                item: data.data?.create_item
            });
        } catch (error) {
            return res.status(500).json({
                error: error.message || 'Error interno del backend'
            });
        }
    }

    const query = `
        query {
            boards(ids: 18410545415) {
                items_page(limit: 500) {
                    items {
                        id
                        name
                        column_values {
                            id
                            text
                            value
                        }
                    }
                }
            }
        }
    `;

    try {
        const response = await fetch('https://api.monday.com/v2', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': token
            },
            body: JSON.stringify({ query })
        });

        const data = await response.json();

        if (!response.ok || data.errors) {
            return res.status(502).json({
                error: data.errors
                    ? JSON.stringify(data.errors)
                    : 'Monday rechazó la solicitud'
            });
        }

        const board = data.data?.boards?.[0];

        if (!board) {
            return res.status(404).json({
                error: 'No se encontró el tablero'
            });
        }

        return res.status(200).json({
            items: board.items_page.items
        });
    } catch (error) {
        return res.status(500).json({
            error: error.message || 'Error interno del backend'
        });
    }
}