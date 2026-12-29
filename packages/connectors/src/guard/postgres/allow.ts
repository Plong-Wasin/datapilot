/**
 * What PostgreSQL statements may call. Everything here reads only its own arguments: nothing
 * takes SQL text, a file, a server setting or another object by name.
 */
const words = (text: string) => new Set(text.trim().split(/\s+/));

export const FUNCTIONS = words(`
  count sum avg min max array_agg string_agg json_agg jsonb_agg json_object_agg jsonb_object_agg
  bool_and bool_or every any_value bit_and bit_or stddev stddev_pop stddev_samp variance var_pop
  var_samp corr covar_pop covar_samp regr_avgx regr_avgy regr_count regr_intercept regr_r2
  regr_slope regr_sxx regr_sxy regr_syy percentile_cont percentile_disc mode

  row_number rank dense_rank percent_rank cume_dist ntile lag lead first_value last_value nth_value

  now statement_timestamp transaction_timestamp clock_timestamp date_trunc date_part extract
  date_bin age make_date make_time make_timestamp make_timestamptz make_interval to_date
  to_timestamp to_char to_number justify_days justify_hours justify_interval timezone isfinite
  overlaps

  lower upper initcap length char_length character_length octet_length substr substring strpos
  position overlay btrim ltrim rtrim replace translate split_part concat concat_ws left right
  lpad rpad repeat reverse format starts_with ascii chr md5 normalize is_normalized to_hex
  string_to_array array_to_string string_to_table regexp_replace regexp_match regexp_matches
  regexp_split_to_array regexp_split_to_table regexp_count regexp_like regexp_substr regexp_instr
  like_escape similar_to_escape

  abs ceil ceiling floor round trunc mod div power sqrt cbrt exp ln log log10 sign pi random
  width_bucket gcd lcm degrees radians sin cos tan asin acos atan atan2

  json_array_elements json_array_elements_text jsonb_array_elements jsonb_array_elements_text
  json_each json_each_text jsonb_each jsonb_each_text json_object_keys jsonb_object_keys
  json_array_length jsonb_array_length json_typeof jsonb_typeof json_extract_path
  json_extract_path_text jsonb_extract_path jsonb_extract_path_text json_build_object
  jsonb_build_object json_build_array jsonb_build_array to_json to_jsonb row_to_json
  array_to_json json_strip_nulls jsonb_strip_nulls jsonb_path_exists jsonb_path_match
  jsonb_path_query jsonb_path_query_array jsonb_path_query_first jsonb_pretty

  array_length array_ndims array_lower array_upper cardinality unnest array_position
  array_positions array_append array_prepend array_cat array_remove array_replace
  num_nulls num_nonnulls

  to_tsvector to_tsquery plainto_tsquery phraseto_tsquery websearch_to_tsquery ts_rank ts_rank_cd

  generate_series
`);

/**
 * Functions that may stand in FROM. The value lists the column names the function itself fixes;
 * an empty list means the single column takes its name from the alias.
 */
export const ROW_SOURCES: ReadonlyMap<string, readonly string[]> = new Map([
  ['generate_series', []],
  ['unnest', []],
  ['json_object_keys', []],
  ['jsonb_object_keys', []],
  ['jsonb_path_query', []],
  ['regexp_split_to_table', []],
  ['string_to_table', []],
  ['json_array_elements', ['value']],
  ['json_array_elements_text', ['value']],
  ['jsonb_array_elements', ['value']],
  ['jsonb_array_elements_text', ['value']],
  ['json_each', ['key', 'value']],
  ['json_each_text', ['key', 'value']],
  ['jsonb_each', ['key', 'value']],
  ['jsonb_each_text', ['key', 'value']],
]);

export const OPERATORS = words(`
  = <> != < > <= >= + - * / % ^ || |/ ||/ @ & | # << >> && ~ ~* !~ !~* ~~ ~~* !~~ !~~*
  -> ->> #> #>> @> <@ ? ?| ?& #- @@ @?
`);

/** Internal names, as the parser spells them: `int` arrives as `int4`, `boolean` as `bool`. */
export const TYPES = words(`
  bool int2 int4 int8 int bigint smallint integer numeric decimal float4 float8 real money
  text varchar bpchar char date time timetz timestamp timestamptz interval json jsonb uuid
  tsvector tsquery
`);

/** Date and time keywords. The other keywords of this kind describe the session. */
export const VALUE_FUNCTIONS = words(`
  SVFOP_CURRENT_DATE SVFOP_CURRENT_TIME SVFOP_CURRENT_TIME_N SVFOP_CURRENT_TIMESTAMP
  SVFOP_CURRENT_TIMESTAMP_N SVFOP_LOCALTIME SVFOP_LOCALTIME_N SVFOP_LOCALTIMESTAMP
  SVFOP_LOCALTIMESTAMP_N
`);
