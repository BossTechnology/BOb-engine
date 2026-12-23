// What the relay reads of BOb's channels, as bob_feeder: the channel map and the
// second key (§4.3, SQ-4). Two views, no table.

export async function leerCanales(db) {
  const { rows } = await db.query(`
    SELECT m.org_id::text, m.channel_id::text, m.tenant_slug, m.source_key,
           (o.channel_id IS NOT NULL) AS declarada
      FROM bob.v_feeder_channel_map m
      LEFT JOIN bob.v_feeder_orga_channels o
        ON o.org_id = m.org_id AND o.channel_id = m.channel_id`)
  return rows
}

// The chat sources, closed: `<connector>-<tenant>`, and today one connector (D55:
// ycloud). The feeder's views do not say whether a channel is voice, so the relay
// does not ask what a channel is not: what is not on this list does not start.
export const CONECTORES_CHAT = Object.freeze(['ycloud'])

export const esChat = (canal) =>
  CONECTORES_CHAT.some((c) => canal.source_key === `${c}-${canal.tenant_slug}`)
