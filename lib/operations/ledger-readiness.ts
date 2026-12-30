export type LedgerReadiness =
  | 'absent'
  | 'partial'
  | 'changed'
  | 'ready'
  | 'unavailable';
type Ledger = 'fees' | 'reviews';
type Definition = { name: string; definition: string };
type Inspection =
  | { state: Exclude<LedgerReadiness, 'ready'> }
  | { state: 'ready'; condition: string; params: string[] };

// The extensions replace existing objects as well as adding new ones.
// An original receipt table or original loyalty guard is not an installation.
const inventories = {
  fees: {
    replaced: ['manual_receipt_uses'],
    added: ['seller_conversion_ledger_v1', 'conversion_credit_required'],
    sqlite: ['conversion_charge_once', 'conversion_credit_once'],
    maria: [
      'seller_conversion_fee_allocations',
      'conversion_receipt_kind_exact',
      'conversion_credit_used',
      'conversion_credit_immutable',
      'conversion_credit_retained',
    ],
    retained: [
      'manual_receipt_use_cap',
      'manual_receipt_recovery_cap',
      'recovery_receipt_cap',
      'manual_receipt_use_transition',
      'manual_receipt_uses_retained',
      'customer_reversal_receipt_use',
      'recovery_attributed_receipt_use',
      'manual_receipt_bank_backing',
    ],
  },
  reviews: {
    replaced: [
      'loyalty_accounts_guard',
      'loyalty_config_guard',
      'loyalty_day_insert_guard',
      'loyalty_day_update_guard',
    ],
    added: [
      'review_points_awards',
      'review_points_day',
      'review_points_history',
      'review_points_post',
      'review_points_guard',
      'review_points_no_update',
      'review_points_no_delete',
    ],
    sqlite: [],
    maria: [],
    retained: [
      'loyalty_redemption_post',
      'loyalty_redemption_guard',
      'wallet_loyalty_source_guard',
      'loyalty_points_balance',
      'loyalty_points_source_guard',
    ],
  },
};

// Only names from the fixed inventories above are interpolated.
function literals(names: string[]) {
  return names.map((name) => `'${name}'`).join(',');
}

function sqliteQuery(ledger: Ledger, names: string[]) {
  const table =
    ledger === 'fees' ? 'manual_receipt_uses' : 'review_points_awards';
  return `SELECT name, sql AS definition FROM sqlite_master
    WHERE sql IS NOT NULL AND (name IN (${literals(names)})
      OR (tbl_name='${table}' AND type IN ('index','trigger')))`;
}

// Same metadata as the native pricing checks. Include the real check clauses,
// key columns, uniqueness, foreign key targets, event, timing and trigger body.
// The view definition can contain this connection's database qualifier.
function mariaQuery(ledger: Ledger, names: string[]) {
  const tables =
    ledger === 'fees'
      ? "'manual_receipt_uses','seller_conversion_fee_allocations'"
      : "'review_points_awards'";
  const list = literals(names);
  const filter = `TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (${tables})`;
  return `SELECT objectName AS name,SHA2(GROUP_CONCAT(item ORDER BY item SEPARATOR ''),256) AS definition
    FROM (
      SELECT TABLE_NAME AS objectName,SHA2(JSON_ARRAY('table',TABLE_NAME,TABLE_TYPE,ENGINE,TABLE_COLLATION,CREATE_OPTIONS),256) AS item
        FROM information_schema.TABLES WHERE ${filter}
      UNION ALL SELECT TABLE_NAME,SHA2(JSON_ARRAY('column',COLUMN_NAME,ORDINAL_POSITION,COLUMN_DEFAULT,IS_NULLABLE,DATA_TYPE,COLUMN_TYPE,
        CHARACTER_SET_NAME,COLLATION_NAME,EXTRA,IS_GENERATED,GENERATION_EXPRESSION),256)
        FROM information_schema.COLUMNS WHERE ${filter}
      UNION ALL SELECT IF(INDEX_NAME IN ('review_points_day','review_points_history'),INDEX_NAME,TABLE_NAME),
        SHA2(JSON_ARRAY('index',TABLE_NAME,INDEX_NAME,NON_UNIQUE,SEQ_IN_INDEX,COLUMN_NAME,COLLATION,SUB_PART,INDEX_TYPE,IGNORED),256)
        FROM information_schema.STATISTICS WHERE ${filter}
      UNION ALL SELECT IF(CONSTRAINT_NAME='conversion_receipt_kind_exact',CONSTRAINT_NAME,TABLE_NAME),
        SHA2(JSON_ARRAY('check',TABLE_NAME,CONSTRAINT_NAME,CHECK_CLAUSE,LEVEL),256)
        FROM information_schema.CHECK_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE() AND TABLE_NAME IN (${tables})
      UNION ALL SELECT k.TABLE_NAME,SHA2(JSON_ARRAY('fk',k.CONSTRAINT_NAME,k.COLUMN_NAME,k.ORDINAL_POSITION,k.REFERENCED_TABLE_NAME,
        k.REFERENCED_COLUMN_NAME,BINARY k.REFERENCED_TABLE_SCHEMA=BINARY DATABASE(),f.UPDATE_RULE,f.DELETE_RULE),256)
        FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.REFERENTIAL_CONSTRAINTS f
          ON f.CONSTRAINT_SCHEMA=k.CONSTRAINT_SCHEMA AND f.CONSTRAINT_NAME=k.CONSTRAINT_NAME AND f.TABLE_NAME=k.TABLE_NAME
        WHERE k.TABLE_SCHEMA=DATABASE() AND k.TABLE_NAME IN (${tables}) AND k.REFERENCED_TABLE_NAME IS NOT NULL
          AND f.CONSTRAINT_SCHEMA=DATABASE() AND f.TABLE_NAME IN (${tables})
    ) AS metadata GROUP BY objectName
    UNION ALL SELECT TRIGGER_NAME,SHA2(JSON_ARRAY('trigger',TRIGGER_NAME,EVENT_OBJECT_TABLE,EVENT_MANIPULATION,
      ACTION_TIMING,ACTION_ORDER,REPLACE(ACTION_STATEMENT,CONCAT(CHAR(13),CHAR(10)),CHAR(10))),256)
      FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() AND EVENT_OBJECT_SCHEMA=DATABASE()
        AND (TRIGGER_NAME IN (${list}) OR EVENT_OBJECT_TABLE IN (${tables}))
    UNION ALL SELECT TABLE_NAME,SHA2(JSON_ARRAY('view',TABLE_NAME,
      REPLACE(VIEW_DEFINITION,CONCAT(CHAR(96),DATABASE(),CHAR(96),'.'),''),CHECK_OPTION,IS_UPDATABLE,SECURITY_TYPE),256)
      FROM information_schema.VIEWS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (${list})
    UNION ALL SELECT 'session', IF(DATABASE() IS NOT NULL AND @@foreign_key_checks=1 AND @@check_constraint_checks=1,'ok','blocked')`;
}

// Ignore SQLite keyword case, whitespace and line endings without changing
// literals, grouping or operators. Retain comments as tokens as well.
function sqliteTokens(sql: string) {
  return sql
    .match(
      /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\w+|\|\||<>|!=|<=|>=|\S/g,
    )
    ?.map((token) => (/^\w/.test(token) ? token.toLowerCase() : token));
}

async function fingerprint(rows: Definition[], maria: boolean) {
  const items = rows.map(
    ({ name, definition }) =>
      [name, maria ? definition : sqliteTokens(definition)] as const,
  );
  items.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const bytes = new TextEncoder().encode(JSON.stringify(items));
  return Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    (b) => b.toString(16).padStart(2, '0'),
  ).join('');
}

// Reviewed proposals and their original overlays, as installed in isolated
// SQLite and MariaDB 10.11 fixtures. No files or migration SQL in the worker.
const fingerprints = {
  sqlite: {
    fees: {
      original: [
        '213f2406297911de628004283cf88bedc76b7d858ab136daa0e2da3d9910e1d1',
      ],
      installed: [
        '7a7295fb1fbd4f693ae5e44739f24a3aeb8292d6ec7f667bf3438159ba158bf9',
      ],
    },
    reviews: {
      original: [
        '699494fbbac8eee2807aa5309a8b2a521613a9bd34a02eded55817fb7d886781',
      ],
      installed: [
        'c01631d9dcc173c5d1e04523f688749325cf5094d5d10da605c2d11c04efa550',
      ],
    },
  },
  maria: {
    // The optional exact kind and state checks in the native parity
    // companion are absent from a fresh base. The proposal replaces only
    // the kind check, preserving the exact state check where installed.
    fees: {
      original: [
        '8506786df2b0203e6a0d58d30d14f2876b8fed4c4933246d12bac8c7cb1e9082',
        'e578fde51c7d23728b4d1e2ec83d1456618d3344dbcb10eb26732c31391de7f2',
        '3d5f5db1561a003a293b9902f3e379ebf0755de677b39073239fbfb2d5c2f2b0',
      ],
      installed: [
        '7b570316839a69d82bf6671439aa8785b4435d334ad4d789f84eeda12f548e53',
        '0101bc2a11f65d1907aef19f379ce2e2b2074648ffd3be6d3ac2ca8df8492d52',
      ],
    },
    // The original guard runs before or after the schedule guard depending
    // on whether the loyalty companion has been applied. The extension
    // recreates this trigger in the same position in both installations.
    reviews: {
      original: [
        '7445d28e8f671dac1bee42d27a59e4e156feffb11cc1a59a967f8ab6f0bf6b82',
        'dbbc0c11419a2e6f6eb674baae6f7a4b3e9ad76b1e37a1e2cead015a8905bd26',
      ],
      installed: [
        'fe952c4fa459302466f01f5a25ae564096a5539c4939f73d9fe05bba005049bb',
        // The cumulative schema restores the reviewed integer-bound comment
        // in loyalty_redemption_guard. Pin that exact inventory separately.
        '7c0599079f60fbcd84abc2fd247e9da9d3423b6f7b7a3c6430ff417df0e493f9',
      ],
    },
  },
};

export async function inspectLedger(
  db: D1Database,
  ledger: Ledger,
): Promise<Inspection> {
  try {
    const maria = 'dialect' in db && db.dialect === 'mariadb';
    const inventory = inventories[ledger];
    const added = [
      ...inventory.added,
      ...(maria ? inventory.maria : inventory.sqlite),
    ];
    const names = [...added, ...inventory.replaced, ...inventory.retained];
    if (!maria && ledger === 'fees') names.push('manual_receipt_use_balance');
    const query = maria
      ? mariaQuery(ledger, names)
      : sqliteQuery(ledger, names);
    const result = await db.prepare(query).all<Definition>();
    // Socket-based native adapters return only rows. D1 normally throws on
    // failure, but also treat an explicit failure response as an outage.
    if (result.success !== undefined && !result.success)
      return { state: 'unavailable' };
    const rows = result.results;
    const found = new Map(rows.map((row) => [row.name, row.definition]));
    if (
      rows.some((row) => typeof row.definition !== 'string') ||
      (maria && found.get('session') !== 'ok')
    )
      return { state: 'unavailable' };
    const pins = fingerprints[maria ? 'maria' : 'sqlite'][ledger];
    const replaced = rows.filter((row) =>
      inventory.replaced.includes(row.name),
    );
    if (
      !added.some((name) => found.has(name)) &&
      (!replaced.length ||
        pins.original.includes(await fingerprint(replaced, maria)))
    )
      return { state: 'absent' };
    if (names.some((name) => !found.has(name))) return { state: 'partial' };
    if (!pins.installed.includes(await fingerprint(rows, maria)))
      return { state: 'changed' };

    // Match the inspected definitions again in the caller's existing write
    // guard. A change after the read fails the batch without extra round trips.
    // Match bytes, independent of the connection's default collation.
    const matches = rows
      .map(() => 'WHEN HEX(?) THEN HEX(definition)=HEX(?)')
      .join(' ');
    const condition = `(SELECT COUNT(*)=${rows.length} AND SUM(CASE HEX(name) ${matches} ELSE 0 END)=${rows.length} FROM (${query}) AS ledger)`;
    return {
      state: 'ready',
      condition,
      params: rows.flatMap((row) => [row.name, row.definition]),
    };
  } catch {
    return { state: 'unavailable' };
  }
}

export async function ledgerReadiness(
  db: D1Database,
  name: Ledger,
): Promise<LedgerReadiness> {
  return (await inspectLedger(db, name)).state;
}
