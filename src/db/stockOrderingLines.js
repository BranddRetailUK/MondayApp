const { brandKey, colourKey, sizeKey } = require('./orderCatalogue');

const stockOrderingLinesSelect = `
  SELECT li.*,
         COALESCE(
           NULLIF(BTRIM(li.ralawise_sku), ''), v.sku_code,
           NULLIF(BTRIM(p.ralawise_sku), ''),
           NULLIF(BTRIM(TO_JSONB(p) ->> 'supplier_sku'), ''),
           NULLIF(BTRIM(TO_JSONB(p) ->> 'catalog_sku'), '')
         ) AS ralawise_sku,
         COALESCE(
           NULLIF(BTRIM(li.catalogue_status), ''), v.sku_status,
           NULLIF(BTRIM(TO_JSONB(p) ->> 'ralawise_catalog_status'), ''),
           NULLIF(BTRIM(p.catalogue_status), ''),
           NULLIF(BTRIM(TO_JSONB(p) ->> 'catalog_status'), ''),
           NULLIF(BTRIM(TO_JSONB(p) ->> 'supplier_status'), '')
         ) AS ralawise_catalog_status,
         v.style_id::int AS ralawise_catalog_style_id,
         p.ralawise_catalog_variant_id AS product_catalog_variant_id,
         equivalent.sku AS pencarrie_ralawise_sku,
         CASE
           WHEN NULLIF(BTRIM(li.pencarrie_sku), '') IS NULL THEN NULL
           WHEN pc.sku IS NULL THEN 'pencarrie_sku_missing_or_changed'
           WHEN parent.match_count = 0 THEN 'ralawise_model_unresolved'
           WHEN parent.match_count > 1 THEN 'ralawise_model_ambiguous'
           WHEN equivalent.match_count = 0 THEN 'ralawise_variant_unavailable'
           WHEN equivalent.match_count > 1 THEN 'ralawise_variant_ambiguous'
         END AS pencarrie_matching_issue
  FROM database_job_line_items li
  LEFT JOIN database_products p ON p.source_product_id = li.source_product_id
  LEFT JOIN database_ralawise_catalog_variants v
    ON v.id = COALESCE(li.ralawise_catalog_variant_id, p.ralawise_catalog_variant_id)
  LEFT JOIN proof_pencarrie_variants pc ON pc.sku = li.pencarrie_sku
    AND pc.style_code = COALESCE(NULLIF(BTRIM(li.supplier_style_code), ''), pc.style_code)
    AND pc.colour_code = COALESCE(NULLIF(BTRIM(li.supplier_colour_code), ''), pc.colour_code)
    AND pc.size = COALESCE(NULLIF(BTRIM(li.supplier_size_code), ''), pc.size)
  LEFT JOIN proof_pencarrie_colours pc_colour
    ON pc_colour.style_code = pc.style_code AND pc_colour.code = pc.colour_code
  LEFT JOIN proof_pencarrie_styles pc_style ON pc_style.code = pc.style_code
  LEFT JOIN database_pc_style_map pc_map ON pc_map.code = pc.style_code
  -- AWDis youth styles in these three ranges use a padded PenCarrie model code.
  LEFT JOIN LATERAL (
    SELECT UPPER(BTRIM(pc_style.supplier_code)) AS pc_model,
           LEFT(UPPER(BTRIM(pc_style.supplier_code)), 2)
             || SUBSTRING(UPPER(BTRIM(pc_style.supplier_code)) FROM 4) AS ralawise_model
    WHERE UPPER(BTRIM(pc_style.supplier_code)) ~ '^(EA|JC|JH)0[0-9]{2}J$'
      AND ${brandKey('pc_style.brand')} = 'awdis'
  ) alias ON TRUE
  LEFT JOIN LATERAL (
    SELECT CASE WHEN COUNT(*) = 1 THEN MIN(s.id) END AS id, COUNT(*) AS match_count
    FROM database_ralawise_catalog_styles s
    WHERE (
      s.id = pc_map.style_id AND NULLIF(BTRIM(s.manufacturer_style_code), '') IS NOT NULL
    ) OR (
      (
        (s.style_code = alias.ralawise_model AND s.manufacturer_style_code = alias.ralawise_model)
        OR s.manufacturer_style_code = alias.pc_model
      )
      AND ${brandKey('s.brand')} = 'awdis'
    )
  ) parent ON TRUE
  LEFT JOIN LATERAL (
    SELECT CASE WHEN COUNT(*) = 1 THEN MIN(rv.sku_code) END AS sku, COUNT(*) AS match_count
    FROM database_ralawise_catalog_variants rv
    JOIN database_ralawise_catalog_colours rc ON rc.id = rv.colour_id
    WHERE rv.style_id = parent.id
      AND rv.is_active IS TRUE
      AND LOWER(BTRIM(rv.sku_status)) = 'live'
      AND ${colourKey('rc.colour_name')} = ${colourKey('pc_colour.name')}
      AND ${colourKey('pc_colour.name')} <> ''
      AND (${colourKey('li.colour')} IS NULL OR ${colourKey('li.colour')} IN ('', ${colourKey('pc_colour.name')}))
      AND ${sizeKey('pc.size')} <> ''
      AND (${sizeKey('li.size')} IS NULL OR ${sizeKey('li.size')} IN ('', ${sizeKey('pc.size')}))
      AND (
        ${sizeKey('rv.size_name')} = ${sizeKey('pc.size')}
        OR SUBSTRING(LOWER(BTRIM(rv.size_name)) FROM '^([0-9]{1,2}/[0-9]{1,2}) years?$')
          = REPLACE(SUBSTRING(pc.size_conversions FROM '(?:^|;)Age:([0-9]{1,2}-[0-9]{1,2})(?:;|$)'), '-', '/')
      )
  ) equivalent ON TRUE`;

function selectStockOrderingLines(client, sourceOrderIds) {
  return client.query(
    `${stockOrderingLinesSelect}
     WHERE li.source_order_id = ANY($1::int[])
       AND li.is_non_deliverable IS NOT TRUE
       AND li.is_internal IS NOT TRUE
     ORDER BY li.source_order_id, COALESCE(li.line_sort_order, li.source_order_item_id),
              li.source_order_item_id`,
    [sourceOrderIds]
  );
}

module.exports = { selectStockOrderingLines, stockOrderingLinesSelect };
