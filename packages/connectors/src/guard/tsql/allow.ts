/**
 * What T-SQL statements may call. Everything here reads only its own arguments: nothing takes
 * SQL text, a file, a server setting or another object by name.
 */
const words = (text: string) => new Set(text.trim().split(/\s+/));

export const FUNCTIONS = words(`
  count count_big sum avg min max stdev stdevp var varp string_agg approx_count_distinct grouping
  grouping_id checksum_agg percentile_cont percentile_disc approx_percentile_cont
  approx_percentile_disc

  row_number rank dense_rank percent_rank cume_dist ntile lag lead first_value last_value

  getdate getutcdate sysdatetime sysutcdatetime sysdatetimeoffset dateadd datediff datediff_big
  datepart datename datetrunc date_bucket day month year eomonth datefromparts datetimefromparts
  datetime2fromparts datetimeoffsetfromparts smalldatetimefromparts timefromparts isdate
  switchoffset todatetimeoffset

  len datalength lower upper ltrim rtrim trim substring charindex patindex replace replicate
  reverse stuff space str concat concat_ws format quotename translate ascii char nchar unicode
  soundex difference string_escape

  abs ceiling floor round power sqrt square exp log log10 sign rand pi sin cos tan cot asin acos
  atan atn2 degrees radians

  isnull isnumeric choose greatest least newid isjson json_value json_query
`);

/** Named apart so that the refusal can say why. Anything else off the list is refused too. */
export const SESSION_FUNCTIONS = words(`
  app_name connectionproperty context_info current_request_id current_transaction_id db_id
  db_name host_id host_name original_db_name original_login program_name schema_id schema_name
  serverproperty session_context sessionproperty suser_id suser_name suser_sid suser_sname
  user_id user_name xact_state
`);

/** Functions whose first argument is a part of a date, written as a bare word. */
export const DATE_PART_FUNCTIONS = words(`
  dateadd datediff datediff_big datepart datename datetrunc date_bucket
`);

export const DATE_PARTS = words(`
  year yy yyyy quarter qq q month mm m dayofyear dy y day dd d week wk ww weekday dw w hour hh
  minute mi n second ss s millisecond ms microsecond mcs nanosecond ns tzoffset tz iso_week isowk
  isoww
`);

/** ScriptDom's names for the built-in types a value may be cast to. */
export const TYPES = words(`
  BigInt Int SmallInt TinyInt Bit Decimal Numeric Money SmallMoney Float Real DateTime
  SmallDateTime Date Time DateTime2 DateTimeOffset Char VarChar Text NChar NVarChar NText Binary
  VarBinary UniqueIdentifier
`);

export const COMPARISONS = words(`
  Equals GreaterThan LessThan GreaterThanOrEqualTo LessThanOrEqualTo NotEqualToBrackets
  NotEqualToExclamation NotLessThan NotGreaterThan
`);

export const BINARY_OPERATORS = words(`
  Add Subtract Multiply Divide Modulo BitwiseAnd BitwiseOr BitwiseXor Concat LeftShift RightShift
`);

export const UNARY_OPERATORS = words('Positive Negative BitwiseNot');
