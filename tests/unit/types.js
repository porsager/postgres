import { t } from '../test.js'
import { Types, camel, toCamel, toPascal } from '../../src/types.js'

const types = Types({})
    , parse = (oid, x) => types.parser(oid)(x)
    , serialize = (oid, x) => types.serializer(oid)(x)

const show = x => Array.isArray(x)
  ? '[' + x.map(show) + ']'
  : x === null ? 'null'
  : x instanceof Date ? 'date:' + (isNaN(x) ? 'invalid' : x.toISOString())
  : Buffer.isBuffer(x) ? 'buffer:' + x.toString('hex')
  : typeof x === 'object' ? 'object:' + JSON.stringify(x)
  : typeof x + ':' + x

const local = (year, ...rest) => {
  const x = new Date(2000, ...rest)
  x.setFullYear(year)
  return x
}

t('Parse scalars as v3 does', async() => [
  'number:1,number:-2,number:3,number:1.5,number:2.25,string:9007199254740993,string:1.10,boolean:true,boolean:false,string:x',
  [
    parse(21, '1'), parse(23, '-2'), parse(26, '3'), parse(700, '1.5'), parse(701, '2.25'),
    parse(20, '9007199254740993'), parse(1700, '1.10'),
    parse(16, 't'), parse(16, 'f'), parse(25, 'x')
  ].map(show).join()
])

t('Parse json and jsonb', async() => [
  'object:{"a":[1,null]}|object:{"b":true}',
  show(parse(114, '{"a":[1,null]}')) + '|' + show(parse(3802, '{"b":true}'))
])

t('Parse bytea hex', async() => [
  'buffer:00ff10',
  show(parse(17, '\\x00ff10'))
])

t('Parse timestamptz with offsets', async() => [
  [
    'date:2024-01-02T03:04:05.678Z',
    'date:2024-01-02T01:04:05.000Z',
    'date:2024-01-02T08:34:05.000Z',
    'date:2024-01-02T03:04:05.123Z'
  ].join(),
  [
    '2024-01-02 03:04:05.678+00',
    '2024-01-02 03:04:05+02',
    '2024-01-02 03:04:05-05:30',
    '2024-01-02 03:04:05.123456+00'
  ].map(x => show(parse(1184, x))).join()
])

t('Parse timestamptz with an offset in seconds', async() => [
  'date:1850-06-15T12:30:00.000Z',
  show(parse(1184, '1850-06-15 13:20:20+00:50:20'))
])

t('Parse timestamptz before year 100 (#1185)', async() => [
  'date:0050-06-15T12:30:00.000Z|date:0050-06-15T12:30:00.000Z|date:0001-01-01T00:00:00.000Z',
  [
    '0050-06-15 12:30:00+00',
    '0050-06-15 13:20:20+00:50:20',
    '0001-01-01 00:00:00+00'
  ].map(x => show(parse(1184, x))).join('|')
])

t('Parse timestamp without time zone as local time, like v3', async() => [
  local(2024, 0, 2, 3, 4, 5, 678).getTime() + ',' + local(50, 5, 15, 12, 30).getTime(),
  parse(1114, '2024-01-02 03:04:05.678').getTime() + ',' + parse(1114, '0050-06-15 12:30:00').getTime()
])

t('Parse timestamp without time zone when the same wall time fell in a daylight saving gap in 2000', async() => {
  const tz = process.env.TZ
  process.env.TZ = 'Europe/Berlin'
  try {
    const x = parse(1114, '2021-03-26 02:30:00')
    return [
      '2021-03-26T01:30:00.000Z',
      x.toISOString()
    ]
  } finally {
    tz === undefined ? delete process.env.TZ : process.env.TZ = tz
  }
})

t('Parse date as UTC midnight, like v3', async() => [
  'date:2024-01-02T00:00:00.000Z|date:0050-06-15T00:00:00.000Z',
  show(parse(1082, '2024-01-02')) + '|' + show(parse(1082, '0050-06-15'))
])

t('Parse infinity for every date type (#728)', async() => [
  'number:Infinity,number:-Infinity,'.repeat(3).slice(0, -1),
  [1082, 1114, 1184].flatMap(oid => [parse(oid, 'infinity'), parse(oid, '-infinity')]).map(show).join()
])

t('Serialize infinity for every date type (#728)', async() => [
  'infinity,-infinity,'.repeat(3).slice(0, -1),
  [1082, 1114, 1184].flatMap(oid => [serialize(oid, Infinity), serialize(oid, -Infinity)]).join()
])

t('Serialize dates as ISO, including before year 100', async() => {
  const old = new Date(Date.UTC(2000, 5, 15, 12, 30))
  old.setUTCFullYear(50)
  return [
    '1970-01-01T00:00:00.000Z,0050-06-15T12:30:00.000Z,1970-01-01T00:00:01.000Z',
    [new Date(0), old, 1000].map(x => serialize(1184, x)).join()
  ]
})

t('Serialize dates before year 1 as BC and after year 9999 without a sign', async() => {
  const at = year => {
    const x = new Date(Date.UTC(2000, 2, 15, 12, 30, 0, 5))
    x.setUTCFullYear(year)
    return x
  }
  return [
    '0044-03-15T12:30:00.005Z BC,0001-03-15T12:30:00.005Z BC,10000-03-15T12:30:00.005Z,275760-09-13T00:00:00.000Z',
    [at(-43), at(0), at(10000), 8.64e15].map(x => serialize(1184, x)).join()
  ]
})

t('Serialize booleans, json and bytea', async() => [
  't|f|{"a":1}|\\x00ff',
  [serialize(16, true), serialize(16, false), serialize(114, { a: 1 }), serialize(17, Buffer.from([0, 255]))].join('|')
])

t('Serialize an ArrayBuffer and any view of one as the bytes they hold', async() => {
  const { buffer } = new Uint8Array([72, 105, 0, 255])
      , xs = [buffer, new DataView(buffer, 1, 2), new Uint16Array(buffer), new Uint8ClampedArray(buffer), new Uint8Array(buffer, 2)]
  return [
    '\\x486900ff,\\x6900,\\x486900ff,\\x486900ff,\\x00ff,{"\\\\x486900ff"}|'.repeat(2),
    [true, false].map(infer => {
      const { serializer } = Types({ infer })
      return xs.map(serializer(17)).concat(serializer(1001)([buffer])) + '|'
    }).join('')
  ]
})

t('Infer types with the v3 rules, and arrays as their array type', async() => [
  '1184,17,17,16,16,20,0,0,0,0,1185,0',
  [
    new Date(), Buffer.from([]), new Uint8Array(1), true, false, 1n, 1, 'a', null, {},
    [new Date()], []
  ].map(types.infer).join()
])

const temporal = typeof Temporal === 'object' && process.versions.node.split('.')[0] > 18

temporal && t('Serialize Temporal values by their type, without annotations', async() => {
  const shaped = Types({ infer: false })
  const xs = [
    [1184, Temporal.Instant.from('2026-11-29T19:35:12.345678Z')],
    [1184, Temporal.ZonedDateTime.from('2026-11-29T20:35:12+01:00[+01:00][u-ca=japanese]')],
    [1114, Temporal.PlainDateTime.from('2026-11-29T19:35:12.345678[u-ca=hebrew]')],
    [1082, Temporal.PlainDate.from('2026-11-29').withCalendar('hebrew')],
    [1083, Temporal.PlainTime.from('19:35:12.345678')],
    [1186, Temporal.Duration.from('P1Y2M3W4DT5H6M7.5S')],
    [1186, Temporal.Duration.from('-P1Y2M3W4DT5H6M7.5S')],
    [25, Temporal.PlainDate.from('2026-11-29')]
  ]
  return [
    [
      '2026-11-29T19:35:12.345678Z', '2026-11-29T20:35:12+01:00', '2026-11-29T19:35:12.345678', '2026-11-29',
      '19:35:12.345678', 'P1Y2M3W4DT5H6M7.5S', 'P-1Y-2M-3W-4DT-5H-6M-7.5S', '2026-11-29'
    ].join().repeat(2),
    xs.map(([oid, x]) => serialize(oid, x)).join() + xs.map(([oid, x]) => shaped.serializer(oid)(x)).join()
  ]
})

temporal && t('Serialize Temporal years before 1 as BC and after 9999 without a sign', async() => [
  '0044-03-15T12:30:00Z BC,0001-03-15 BC,10000-03-15T12:30:00,{"0001-03-15 BC","2026-03-15"}',
  [
    serialize(1184, Temporal.Instant.from('-000043-03-15T12:30:00Z')),
    serialize(1082, Temporal.PlainDate.from('0000-03-15')),
    serialize(1114, Temporal.PlainDateTime.from('+010000-03-15T12:30')),
    serialize(1182, [Temporal.PlainDate.from('0000-03-15'), Temporal.PlainDate.from('2026-03-15')])
  ].join()
])

temporal && t('Infer Temporal values as their date and time types', async() => [
  '1184,1184,1114,1082,1083,1186,1185,0',
  [
    Temporal.Instant.from('2026-11-29T19:35:12Z'), Temporal.ZonedDateTime.from('2026-11-29T20:35:12+01:00[+01:00]'),
    Temporal.PlainDateTime.from('2026-11-29T19:35:12'), Temporal.PlainDate.from('2026-11-29'), Temporal.PlainTime.from('19:35:12'),
    Temporal.Duration.from('PT1H'), [Temporal.Instant.from('2026-11-29T19:35:12Z')], Temporal.PlainYearMonth.from('2026-11')
  ].map(types.infer).join()
])

t('Parse built-in arrays without a fetch', async() => [
  [
    '[number:1,number:2]', '[string:a,string:b c]', '[boolean:true,boolean:false]', '[string:1,string:2]',
    '[date:1970-01-01T00:00:00.000Z]', '[object:{"a":1}]', '[buffer:01]'
  ].join('|'),
  [
    parse(1007, '{1,2}'),
    parse(1009, '{a,"b c"}'),
    parse(1000, '{t,f}'),
    parse(1016, '{1,2}'),
    parse(1185, '{"1970-01-01 00:00:00+00"}'),
    parse(199, '{"{\\"a\\":1}"}'),
    parse(1001, '{"\\\\x01"}')
  ].map(show).join('|')
])

t('Built-in multirange arrays keep their elements and nulls without a fetch', async() => [
  '[string:{[1,3),[6,9)},null]|[string:C,null]|true',
  [
    show(parse(6150, '{"{[1,3),[6,9)}",NULL}')),
    show(parse(4192, '{C,NULL}')),
    [3644, 6150, 6151, 6152, 6153, 6155, 6157].every(oid => types.known(oid))
  ].join('|')
])

t('An array value that ends early is parsed without hanging', async() => [
  '[string:a]|[]|[[string:1]]',
  [
    parse(1009, '{a'),
    parse(1009, '{"a'),
    parse(1009, '{{1')
  ].map(show).join('|')
])

t('Parse infinity in timestamp arrays', async() => [
  '[number:Infinity,number:-Infinity,null]',
  show(parse(1185, '{infinity,-infinity,NULL}'))
])

t('Array NULL is null', async() => [
  '[number:1,null,number:3]|[null,string:a,null]',
  show(parse(1007, '{1,NULL,3}')) + '|' + show(parse(1009, '{NULL,a,NULL}'))
])

t('Array quoted "NULL" stays a string', async() => [
  '[string:NULL,null,string:a b,null,string:NULL]',
  show(parse(1009, '{"NULL",NULL,"a b",NULL,"NULL"}'))
])

t('Array NULL in nested arrays', async() => [
  '[[number:1,null],[null,number:4]]',
  show(parse(1007, '{{1,NULL},{NULL,4}}'))
])

t('Array NULL with the box ; delimiter', async() => [
  '[string:(1,2),(3,4),null]',
  show(parse(1020, '{(1,2),(3,4);NULL}'))
])

t('Array parser is not called for NULL', async() => {
  const parsed = []
      , types = Types({ types: { text: { to: 25, from: [25], serialize: x => x, parse: x => parsed.push(x) } } })
  types.parser(1009)('{a,NULL,"NULL"}')
  return ['a,NULL', parsed.join()]
})

t('Array of only NULL, empty arrays and empty strings', async() => [
  '[null,null]|[]|[string:,string:a]',
  show(parse(1009, '{NULL,NULL}')) + '|' + show(parse(1009, '{}')) + '|' + show(parse(1009, '{"",a}'))
])

t('Array escapes', async() => [
  '[string:Hello "you",string:c:\\windows,string:{x},string:a,b]',
  show(parse(1009, '{"Hello \\"you\\"","c:\\\\windows","{x}","a,b"}'))
])

t('Array with explicit bounds', async() => [
  '[number:1,number:2]',
  show(parse(1007, '[0:1]={1,2}'))
])

t('Serialize arrays', async() => [
  '{"1",NULL,"3"}|{{"a"},{"b"}}|{"NULL"}|{"Hello \\"you\\"","c:\\\\windows"}|{}|{"(1,2),(3,4)";"(5,6),(7,8)"}',
  [
    serialize(1007, [1, null, 3]),
    serialize(1009, [['a'], ['b']]),
    serialize(1009, ['NULL']),
    serialize(1009, ['Hello "you"', 'c:\\windows']),
    serialize(1009, []),
    serialize(1020, ['(1,2),(3,4)', '(5,6),(7,8)'])
  ].join('|')
])

t('Serialize arrays with the element serializer', async() => [
  '{"t","f",NULL}',
  serialize(1000, [true, false, null])
])

t('Serialize missing array elements with the undefined transform', async() => {
  const values = new Array(2)
      , serialize = Types({ transform: { undefined: null } }).serializer(1009)
  values[1] = 'row'
  return ['{NULL,"row"}|{{NULL,"row"},{"a","b"}}', serialize(values) + '|' + serialize([values, ['a', 'b']])]
})

t('Reject missing array elements without an undefined transform', async() => {
  const values = new Array(2)
  values[1] = 'row'
  try {
    return ['UNDEFINED_VALUE', serialize(1009, values)]
  } catch (error) {
    return ['UNDEFINED_VALUE', error.code]
  }
})

t('Array round trip keeps NULL and "NULL" apart', async() => [
  '[string:NULL,null,string:a]',
  show(parse(1009, serialize(1009, ['NULL', null, 'a'])))
])

t('Parse timestamptz in a DateStyle other than ISO as Date does', async() => [
  'date:2026-10-19T12:00:00.000Z',
  show(parse(1184, 'Mon Oct 19 12:00:00 2026 UTC'))
])

t('toCamel and toPascal keep a trailing underscore and an empty name', async() => [
  'a_,aB_,,A_,AB_,',
  [toCamel('a_'), toCamel('a_b_'), toCamel(''), toPascal('a_'), toPascal('a_b_'), toPascal('')].join()
])

t('Array escapes with trailing backslashes and adjacent escaped quotes', async() => [
  '[string:a\\,string:a\\"b,string:\\",string:plain]',
  show(parse(1009, '{"a\\\\","a\\\\\\"b","\\\\\\"","plain"}'))
])

t('toCamel and toPascal handle leading and double underscores', async() => [
  '_a,a_b,plain,_a,A_b,Plain',
  [toCamel('_a'), toCamel('a__b'), toCamel('plain'), toPascal('_a'), toPascal('a__b'), toPascal('plain')].join()
])

t('camel.value.from transforms nested jsonb objects and arrays', async() => {
  const input = { brand_id: 1, nested_obj: { inner_key: 'v' }, item_list: [{ item_name: 'a' }] }
      , out = camel.value.from(input, { type: 3802 })
  return [
    '1|v|a',
    [out.brandId, out.nestedObj.innerKey, out.itemList[0].itemName].join('|')
  ]
})
