export type Language = "es" | "en";

export type AlbionServer = "americas" | "europe" | "asia";

export type ActivityProfile =
  | "world_boss"
  | "avalonian"
  | "ganking"
  | "tracking"
  | "static_dungeon"
  | "castles"
  | "zvz";

export type FineDestination = "guild_fund" | "redistribute_to_party";

export type AuditItemStatus =
  | "deposited"
  | "lost_on_death"
  | "resolved"
  | "missing";

export interface RegionPlayerSession {
  player_name: string;
  player_id: string;
  player_main_weapon?: string | null;
}

export type AvatarFrameId =
  | "none"
  | "top1"
  | "top2"
  | "top3"
  | "crystal"
  | "crucible"
  | "arena";

export interface AppConfig {
  language: Language;
  active_server: AlbionServer;
  active_profile_id: string | null;
  price_cache_ttl_secs: number;
  cta_min_assists: number;
  dedupe_window_secs: number;
  player_name?: string | null;
  player_id?: string | null;
  player_main_weapon?: string | null;
  player_avatar?: string | null;
  player_avatars?: Record<string, string>;
  player_avatar_frames?: Record<string, AvatarFrameId>;
  region_sessions?: Record<string, RegionPlayerSession>;
  live_capture_enabled?: boolean;
  capture_adapter?: string | null;
  capture_debug_log?: boolean;
}

export interface ActivityPreset {
  activity: ActivityProfile;
  guild_tax_bps: number;
  tab_discount_bps: number;
  default_scout_fixed_pay: number;
  caller_weight_bps: number;
  fine_destination: FineDestination;
}

export interface GuildEconomyRules {
  default_activity: ActivityProfile;
  default_guild_tax_bps: number;
  tab_discount_bps: number;
  default_scout_fixed_pay: number;
  default_fine_destination: FineDestination;
  presets: ActivityPreset[];
}

export interface RegearRules {
  cta_min_assists: number;
  min_item_power: number;
  role_allowances: Record<string, number>;
}

export interface GuildProfile {
  schema_version: number;
  id: string;
  name: string;
  guild_id: string | null;
  alliance_tag: string | null;
  server: AlbionServer;
  language: Language;
  economy: GuildEconomyRules;
  regear: RegearRules;
  members: string[];
  updated_at: string;
}

export interface VerifiedLocalPlayer {
  server: AlbionServer;
  player_name: string;
  last_seen_at_utc: string;
}

export type FarmingRange = "today" | "7d" | "30d" | "total";

export interface FarmingBestDrop {
  item_id: string;
  name_es: string;
  name_en: string;
  estimated_silver: number;
  date_utc: string;
}

interface FarmingTotals {
  estimated_silver: number;
  fame: number | null;
  chests: number;
  loot_bags: number | null;
}

export interface FarmingMonth extends FarmingTotals {
  market_mail_net?: number;
  market_mail_net_total?: number;
  best_session_silver: number | null;
  days: (FarmingTotals & { date_utc: string })[];
}

export interface DailyFarmingPoint {
  date_utc: string;
  estimated_silver: number;
  active_minutes: number;
  dungeons_completed: number;
  chests_green: number;
  chests_blue: number;
  chests_purple: number;
  chests_gold: number;
  chests_total: number;
  items_looted: number;
}

export interface FarmingSummary {
  server: AlbionServer;
  player_name: string;
  range: FarmingRange | string;
  estimated_silver: number;
  active_minutes: number;
  dungeons_completed: number;
  chests_green: number;
  chests_blue: number;
  chests_purple: number;
  chests_gold: number;
  chests_total: number;
  items_looted: number;
  active_days: number;
  best_drop: FarmingBestDrop | null;
  daily_series: DailyFarmingPoint[];
}

export interface BootstrapPayload {
  temporary_storage?: boolean;
  config: AppConfig;
  active_profile: GuildProfile;
  profiles: GuildProfile[];
  default_presets: ActivityPreset[];
  player_snapshot: PlayerProfileSnapshot | null;
  region_snapshots?: Record<string, PlayerProfileSnapshot>;
  verified_local_players?: VerifiedLocalPlayer[];
}

export type ChestTimeFilter =
  | { mode: "all" }
  | { mode: "last_hours"; hours: number }
  | { mode: "since_utc"; time: string }
  | { mode: "range_utc"; start?: string | null; end?: string | null };

export type ChestWindowKind =
  | "deposit_burst"
  | "clearing_sweep"
  | "withdrawal_only";

export interface ChestDetectedWindow {
  id: string;
  kind: ChestWindowKind;
  start_utc: string;
  end_utc: string;
  entry_count: number;
  player_count: number;
  depositor_count: number;
  total_deposits: number;
  total_withdrawals: number;
  primary_player: string | null;
}

export interface ChestTimeFilterSummary {
  total_entries: number;
  kept_entries: number;
  discarded_entries: number;
  undated_entries: number;
  window_start_utc: string | null;
  window_end_utc?: string | null;
  latest_entry_utc: string | null;
}

export interface ChestLogEntry {
  timestamp: string;
  player: string;
  item_name: string;
  enchantment: number;
  quality: number;
  amount: number;
  kind: "deposit" | "withdrawal";
  raw_line: number;
  clearing_sweep?: boolean;
}

export interface ChestParseResult {
  entries: ChestLogEntry[];
  detected_language: Language | null;
  total_deposits: number;
  total_withdrawals: number;
  warnings: string[];
  time_filter?: ChestTimeFilterSummary | null;
  detected_windows?: ChestDetectedWindow[];
  recommended_window_id?: string | null;
}

export interface GuildMemberEntry {
  name: string;
  rank: string | null;
}

export interface ExternalLootEvent {
  timestamp: string;
  epoch_secs: number | null;
  player: string;
  player_guild: string | null;
  player_alliance: string | null;
  item_id: string | null;
  item_name: string;
  enchantment: number;
  quality?: number;
  quantity: number;
  looted_from: string | null;
  estimated_value: number;
  caller_source: string;
}

export interface ExternalLootParseResult {
  events: ExternalLootEvent[];
  detected_format: string;
  warnings: string[];
}

export interface CallerLootBatch {
  caller_name: string;
  events: ExternalLootEvent[];
}

export interface DeathLossEntry {
  player: string;
  item_id: string | null;
  item_name: string;
  enchantment: number;
  quality?: number;
  quantity: number;
  kill_event_id: number | null;
}

export interface ManualResolution {
  player: string;
  item_key: string;
  quantity: number;
  note: string;
}

export interface AuditInput {
  caller_batches: CallerLootBatch[];
  chest_entries: ChestLogEntry[];
  death_losses: DeathLossEntry[];
  resolutions: ManualResolution[];
  guild_members: string[];
  price_overrides: Record<string, number>;
  dedupe_window_secs: number;
  tolerance_secs?: number;
}

export interface MergeSummary {
  total_raw_events: number;
  deduplicated_events: number;
  merged_events_count: number;
  callers: string[];
}

export interface AuditItemRecord {
  item_key: string;
  player_name: string;
  item_name: string;
  item_id: string | null;
  clearing_sweep?: boolean;
  enchantment: number;
  quality?: number;
  quantity_looted: number;
  quantity_deposited: number;
  quantity_withdrawn: number;
  quantity_lost_on_death: number;
  quantity_resolved: number;
  quantity_missing: number;
  estimated_unit_value: number;
  estimated_missing_value: number;
  status: AuditItemStatus;
  caller_sources: string[];
  notes: string | null;
}

export interface SuspiciousWithdrawal {
  player_name: string;
  item_name: string;
  item_id?: string | null;
  clearing_sweep?: boolean;
  enchantment: number;
  quality?: number;
  net_withdrawn: number;
  timestamp: string;
}

export interface PlayerAuditSummary {
  player_name: string;
  in_guild_roster: boolean;
  total_looted: number;
  total_deposited: number;
  total_lost_on_death: number;
  total_resolved: number;
  total_missing: number;
  estimated_missing_silver: number;
  suspicious_withdrawals_count: number;
  status: AuditItemStatus;
}

export interface AuditStatusCounts {
  deposited: number;
  lost_on_death: number;
  resolved: number;
  missing: number;
}

export interface NontradableTotal {
  player_name: string;
  bags: number;
  tomes: number;
  silver: number;
}

export interface AuditReport {
  matched?: { temporal: number; residual: number };
  chest_only?: boolean;
  nontradable_by_player?: NontradableTotal[];
  merge_summary: MergeSummary;
  items: AuditItemRecord[];
  players: PlayerAuditSummary[];
  suspicious_withdrawals: SuspiciousWithdrawal[];
  counts_by_status: AuditStatusCounts;
  total_estimated_missing_silver: number;
}

export interface AuditExportResponse {
  discord_markdown: string;
  csv: string;
  json: string;
}

export type ValuationMode =
  | {
      mode: "tab_discount";
      estimated_tab_silver: number;
      discount_bps: number;
    }
  | {
      mode: "manual_closed_price";
      closed_silver: number;
    };

export type RepairsOrder = "before_tax" | "after_tax";
export type RoleBonus =
  | { kind: "percent"; bps: number }
  | { kind: "fixed"; amount_silver: number };

export interface SplitExpense {
  label: string;
  amount_silver: number;
  reimburse_to: string | null;
}

export type ParticipantPayMode =
  | {
      kind: "weighted_share";
      weight_bps: number;
      minutes_played: number;
    }
  | {
      kind: "fixed_pay";
      amount_silver: number;
    };

export interface ParticipantFine {
  percent_bps?: number;
  reason: string;
  amount_silver: number;
}

export type SplitParticipantRole = "member" | "caller" | "scout" | "excluded";

export interface SplitParticipantInput {
  player_name: string;
  role: SplitParticipantRole;
  pay_mode: ParticipantPayMode;
  fines: ParticipantFine[];
}

export interface SplitInput {
  session_title: string;
  activity: ActivityProfile;
  valuation: ValuationMode;
  expenses: SplitExpense[];
  guild_tax_bps: number;
  repairs_order: RepairsOrder;
  caller_bonus?: RoleBonus;
  scout_bonus?: RoleBonus;
  fine_destination: FineDestination;
  participants: SplitParticipantInput[];
  nontradable_silver_by_player?: Record<string, number>;
  deduct_nontradable_silver?: boolean;
}

export interface ParticipantPayout {
  player_name: string;
  role: SplitParticipantRole;
  is_fixed_pay: boolean;
  weight_bps: number;
  minutes_played: number;
  share_ratio_bps: number;
  base_payout_silver: number;
  role_bonus_silver: number;
  fine_bonus_silver: number;
  fines_applied_silver: number;
  unpaid_fine_debt_silver: number;
  net_payout_silver: number;
  nontradable_deducted_silver?: number;
  fine_reasons: string[];
}

export interface SplitResult {
  session_title: string;
  activity: ActivityProfile;
  raw_estimated_silver: number;
  tab_discount_silver: number;
  tab_discount_bps: number;
  effective_gross_silver: number;
  expenses_total_silver: number;
  guild_tax_bps: number;
  guild_tax_silver: number;
  uncovered_expenses_silver: number;
  caller_bonus_silver: number;
  scout_bonus_silver: number;
  net_after_expenses_silver: number;
  total_deductions_silver: number;
  scout_count: number;
  per_scout_bonus_silver: number;
  base_per_person_silver: number;
  fixed_pay_total_silver: number;
  weighted_pool_silver: number;
  fines_collected_silver: number;
  fines_to_guild_silver: number;
  nontradable_to_guild_silver?: number;
  fines_redistributed_silver: number;
  rounding_remainder_silver: number;
  rounding_distributed_silver: number;
  total_guild_silver: number;
  total_players_payout_silver: number;
  fine_destination: FineDestination;
  payouts: ParticipantPayout[];
  warnings: string[];
}

export interface SplitComputationResponse {
  result: SplitResult;
  discord_markdown: string;
  csv: string;
  json: string;
}

export interface SplitDbRecord {
  id: string;
  session_id: string | null;
  guild_profile_id: string | null;
  title: string;
  activity_type: string;
  gross_silver: number;
  valuation_mode: string;
  tab_discount_bps: number;
  expenses_silver: number;
  guild_tax_silver: number;
  net_distributable_silver: number;
  input_json: string;
  result_json: string;
  discord_markdown: string;
  created_at: string;
}

export interface PingSplitRecord {
  id: string;
  title: string;
  activity_type: ActivityProfile;
  utc_stamp: string;
  gross_silver: number;
  bank_repair_silver: number;
  net_chest_silver: number;
  participants_count: number;
  party_cap: number | null;
  caller_pct: number;
  caller_silver: number;
  scout_count: number;
  scouts_total_silver: number;
  per_scout_silver: number;
  distributable_silver: number;
  per_person_silver: number;
  missing_players_json: string;
  discord_markdown: string;
  created_at: string;
}

export interface SavePingSplitPayload {
  id?: string;
  title: string;
  activity_type: ActivityProfile;
  utc_stamp: string;
  gross_silver: number;
  bank_repair_silver: number;
  net_chest_silver: number;
  participants_count: number;
  party_cap: number | null;
  caller_pct: number;
  caller_silver: number;
  scout_count: number;
  scouts_total_silver: number;
  per_scout_silver: number;
  distributable_silver: number;
  per_person_silver: number;
  missing_players_json: string;
  discord_markdown: string;
}

export interface CatalogItem {
  item_id: string;
  name_en: string;
  name_es: string;
  category: string;
  tier: number;
  supports_quality: boolean;
  supports_enchantment?: boolean;
  max_enchantment?: number;
}

export type MarketBrowseBranch =
  | "weapons"
  | "armor"
  | "accessories"
  | "mounts"
  | "resources"
  | "consumables_tools";

export interface CatalogBrowseResponse {
  items: CatalogItem[];
  total: number;
  has_more: boolean;
  supports_enchantment: boolean;
  max_enchantment: number;
}

export type CatalogSource = "live" | "cached" | "fallback";

export interface CatalogStatus {
  total_items: number;
  source: CatalogSource;
  updated_at: number | null;
  warning: string | null;
}

export interface CityPriceQuote {
  craft_sell_reference?: number;
  city: string;
  quality: number;
  sell_quality?: number;
  buy_quality?: number;
  sell_price_min: number;
  sell_price_min_date: string;
  buy_price_max: number;
  buy_price_max_date: string;
  fetched_at: number;
  is_stale: boolean;
  sell_stale: boolean;
  buy_stale: boolean;
}

export interface Resale {
  quoted_at: number;
  from: string;
  to: string;
  quality: number;
  cost: number;
  profit: number;
}

export interface QualityAvailability {
  quality: number;
  active_sell_cities: number;
  active_buy_cities: number;
  best_sell_price: number;
  best_buy_price: number;
}

export interface ItemMarketComparison {
  item_id: string;
  display_name_en: string;
  display_name_es: string;
  quality: number;
  supports_quality: boolean;
  supports_enchantment?: boolean;
  quotes: CityPriceQuote[];
  available_qualities?: QualityAvailability[];
  cheapest_sell_city: string | null;
  cheapest_sell_price: number;
  cheapest_sell_quality?: number;
  highest_buy_city: string | null;
  highest_buy_price: number;
  highest_buy_quality?: number;
  black_market_buy_price: number;
  black_market_buy_quality?: number;
  black_market_sell_price: number;
  arbitrage_profit_silver: number;
  resale: Resale | null;
  premium_resale: Resale | null;
}

export interface MarketQueryResponse {
  server: AlbionServer;
  items: ItemMarketComparison[];
  from_cache_only: boolean;
  fetched_live_count: number;
  warning: string | null;
  rate_limited: boolean;
  cooldown_secs: number;
}

export interface CatalogSlicePriceQuote {
  item_id: string;
  best_sell_price: number;
  best_sell_city: string | null;
  best_buy_price: number;
  best_buy_city: string | null;
  sell_stale: boolean;
  buy_stale: boolean;
  from_cache: boolean;
}

export interface CatalogSlicePricesResponse {
  server: AlbionServer;
  quotes: CatalogSlicePriceQuote[];
  from_cache_only: boolean;
  fetched_live_count: number;
  rate_limited: boolean;
  cooldown_secs: number;
}

export interface GuildSearchHit {
  id: string;
  name: string;
  alliance_name: string | null;
  kill_fame: number;
}

export interface EquipmentSlot {
  Type: string;
  Quality: number;
  Count: number;
}

export interface KillboardEquipment {
  MainHand: EquipmentSlot | null;
  OffHand: EquipmentSlot | null;
  Head: EquipmentSlot | null;
  Armor: EquipmentSlot | null;
  Shoes: EquipmentSlot | null;
  Cape: EquipmentSlot | null;
  Bag: EquipmentSlot | null;
  Mount: EquipmentSlot | null;
  Food?: EquipmentSlot | null;
  Potion?: EquipmentSlot | null;
}

export interface VictimInventoryItem {
  type_id: string;
  name_es: string;
  name_en: string;
  quality: number;
  count: number;
}

export interface PlayerSearchHit {
  id: string;
  name: string;
  guild_id: string | null;
  guild_name: string | null;
  alliance_name: string | null;
  kill_fame: number;
  death_fame: number;
}

export interface KillGroupMember {
  name: string | null;
  fame: number | null;
}

export interface KillAssist {
  name: string;
  guild: string;
  alliance: string;
  weapon: string | null;
  quality: number;
  ip: number;
  damage_pct: number | null;
  healing_pct: number | null;
}

export interface PlayerCombatEntry {
  reported_participants?: number;
  group_members?: KillGroupMember[];
  assists?: KillAssist[];
  event_id: number;
  timestamp: string;
  outcome: "kill" | "death";
  opponent_name: string;
  opponent_guild: string;
  opponent_alliance: string;
  player_weapon: string | null;
  player_weapon_quality: number;
  opponent_weapon: string | null;
  opponent_weapon_quality: number;
  player_item_power: number;
  opponent_item_power: number;
  fame: number;
  participants_count: number;
  player_equipment: KillboardEquipment;
  opponent_equipment?: KillboardEquipment;
  victim_inventory?: VictimInventoryItem[];
  estimated_gear_value?: number;
}

export interface PlayerPveBreakdown {
  royal?: number | null;
  total: number;
  outlands: number;
  avalon: number;
  mists: number;
  hellgate: number;
  corrupted_dungeon: number;
}

export interface PlayerLifetimeStats {
  pve: PlayerPveBreakdown;
  gathering_total: number;
  crafting_total: number;
  fishing_fame: number;
  farming_fame: number;
}

export interface PlayerProfileSnapshot {
  schema_version?: number;
  server: AlbionServer;
  player_id: string;
  name: string;
  guild_id: string | null;
  guild_name: string | null;
  alliance_name: string | null;
  allianceTag?: string | null;
  kill_fame: number;
  death_fame: number;
  pve_fame: number;
  lifetime_stats?: PlayerLifetimeStats;
  fame_ratio: number;
  recent_kills: number;
  recent_deaths: number;
  latest_item_power: number;
  latest_equipment: KillboardEquipment;
  combats: PlayerCombatEntry[];
  synced_at_utc: string;
}

export interface AuditSessionRecord {
  id: string;
  guild_profile_id: string | null;
  title: string;
  activity_type: string;
  status: string;
  raw_chest_logs: string;
  raw_loot_logs: string;
  summary_json: string;
  created_at: string;
  updated_at: string;
}

export interface PriceHistoryPoint {
  timestamp: string;
  avg_price: number;
  item_count: number;
}

export interface CityPriceHistory {
  city: string;
  quality: number;
  points: PriceHistoryPoint[];
}

export interface MarketHistoryResponse {
  server: AlbionServer;
  item_id: string;
  quality: number;
  days: number;
  time_scale?: number;
  series: CityPriceHistory[];
  aggregated: PriceHistoryPoint[];
  warning: string | null;
  rate_limited: boolean;
  cooldown_secs?: number;
}

export interface MarketplaceCommentRecord {
  id: string;
  listing_id: string;
  author_name: string;
  offer_silver: number | null;
  message: string;
  created_at_utc: string;
}

export interface MarketplaceListingRecord {
  id: string;
  server: AlbionServer;
  kind: "sell" | "buy";
  item_id: string;
  item_name_es: string;
  item_name_en: string;
  enchantment: number;
  quality: number;
  supports_quality: boolean;
  quantity: number;
  price_silver: number;
  city: string;
  seller_name: string;
  description: string;
  created_at_utc: string;
  comments: MarketplaceCommentRecord[];
}

export interface CreateMarketplaceListingPayload {
  id?: string;
  server: AlbionServer;
  kind: "sell" | "buy";
  item_id: string;
  item_name_es: string;
  item_name_en: string;
  enchantment: number;
  quality: number;
  supports_quality: boolean;
  quantity: number;
  price_silver: number;
  city: string;
  seller_name: string;
  description: string;
  created_at_utc?: string;
}

export interface AddMarketplaceCommentPayload {
  listing_id: string;
  author_name: string;
  offer_silver: number | null;
  message: string;
}

export interface CacheStats {
  price_cache_rows: number;
  audit_sessions_count: number;
  split_records_count: number;
  regear_reviews_count: number;
}

export interface SplitTransferPlayer {
  player_name: string;
  missing_silver: number;
}

export interface SplitTransferPayload {
  id: string;
  session_title: string;
  activity: ActivityProfile;
  deposited_silver: number;
  players: SplitTransferPlayer[];
}

export type AdapterKind = "any" | "ethernet" | "wifi" | "vpn" | "other";

export interface NetworkAdapterInfo {
  id: string;
  label: string;
  description: string | null;
  addresses: string[];
  kind: AdapterKind;
  is_up: boolean;
  is_running: boolean;
  is_loopback: boolean;
  recommended: boolean;
}

export interface PermissionDiagnostic {
  os: string;
  needs_permission: boolean;
  title_es: string;
  title_en: string;
  summary_es: string;
  summary_en: string;
  command_hint: string | null;
  is_appimage?: boolean;
  can_elevate_now?: boolean;
  action_url?: string | null;
}

export type ListenerConnectionState =
  | "disabled"
  | "waiting"
  | "connected"
  | "permission_required"
  | "error";

export interface ProfileMismatchInfo {
  detectedPlayerName?: string | null;
  detectedServer?: AlbionServer | null;
  activeProfileName?: string | null;
  activeServer: AlbionServer;
}

export interface ListenerStatusPayload {
  enabled: boolean;
  state: ListenerConnectionState;
  adapter_id: string | null;
  adapter_label: string | null;
  packets_seen: number;
  events_decoded: number;
  loot_events: number;
  last_packet_at_ms: number | null;
  diagnostic: PermissionDiagnostic | null;
  error_message: string | null;
  debug_log_enabled: boolean;
  debug_log_path: string | null;
  opcodes_config_path: string | null;
  detected_player_name?: string | null;
  profile_mismatch?: ProfileMismatchInfo | null;
}

export interface LiveLootedItem {
  item_id: string;
  name_es: string;
  name_en: string;
  enchantment: number;
  quality: number;
  quantity: number;
  estimated_unit_value: number;
  /** Total redeemable value of this stack, never a market estimate. */
  nontradable_silver?: number;
  timestamp_utc: string;
}

export type ZvzScope = "guild" | "alliance";
export interface ZvzLoot extends LiveLootedItem {
  player_name: string;
  source: "pvp" | "chest" | "objective" | "nontradable";
  looted_from: string | null;
  looted_in_combat: boolean;
  is_ally?: boolean;
}

export interface ZvzSnapshot {
  session_id: string;
  revision: number;
  scope: ZvzScope;
  guild_name: string | null;
  alliance_name: string | null;
  roster_count: number;
  anti_trash: boolean;
  chests_opened: number;
  objectives: number;
  guild_loot: ZvzLoot[];
  external_loot: ZvzLoot[];
}

export type ZvzControls = Partial<Pick<ZvzSnapshot, "scope" | "anti_trash">> & {
  session_id: string;
  objective_delta?: number;
};

export interface PartyLootFeedItem {
  id: string;
  item_id: string;
  item_name: string;
  name_es: string;
  name_en: string;
  tier: number;
  enchantment: number;
  quality: number;
  player_name: string;
  quantity: number;
  unit_price: number;
  total_price: number;
  timestamp: string;
  picked_at_ms: number;
}

export type PartyRole = "healer" | "tank" | "support" | "dps" | "unknown";

export interface LiveCombatPlayer {
  is_local?: boolean;
  fame?: number | null;
  estimated_fame?: number;
  direct_silver: number;
  role: PartyRole;
  player_id: string | null;
  is_leader: boolean;
  player_name: string;
  weapon_id: string | null;
  departed?: boolean;
  damage_taken?: number;
  damage: number;
  healing: number;
  estimated_silver?: number;
  looted_items: LiveLootedItem[];
}

export interface CombatLootLiveUpdate {
  connected: boolean;
  in_party: boolean;
  party_member_count: number;
  party_started_at_ms: number | null;
  combat_elapsed_ms: number;
  party_total_loot_silver?: number;
  zone_name: string | null;
  party_members: LiveCombatPlayer[];
  party_loot_feed?: PartyLootFeedItem[];
  updated_at_ms: number;
}

export type MobileViewMode = "solo" | "party" | "loot";

export interface LanQrStatus {
  running: boolean;
  url: string | null;
  lan_ip: string | null;
  port: number | null;
  qr_svg: string | null;
  connected_clients: number;
  view_mode?: MobileViewMode;
  keep_screen_awake?: boolean;
  error: string | null;
}

export type NewsBodyBlock =
  | { kind: "heading"; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list"; items: string[] }
  | { kind: "image"; url: string };

export interface AlbionNewsItem {
  id: string;
  title: string;
  url: string;
  published_at_utc: string;
  summary: string;
  image_url: string | null;
  category: string;
  source: string;
  body_blocks?: NewsBodyBlock[];
}

export type BattleScope = "guild" | "zvz" | "recent";

export interface BattleSideSummary {
  label: string;
  alliance_name: string | null;
  primary_guild_name: string;
  guilds_count: number;
  players: number;
  kills: number;
  deaths: number;
  kill_fame: number;
}

export interface BattleSummaryItem {
  id: number;
  start_time: string;
  end_time: string;
  duration_secs: number;
  total_fame: number;
  total_kills: number;
  total_players: number;
  matchup_label: string;
  side_a: BattleSideSummary | null;
  side_b: BattleSideSummary | null;
  other_sides_count: number;
  guild_names: string[];
  alliance_names: string[];
  contains_player_guild: boolean;
}

export interface BattlePage {
  recent_offset: number | null;
  fame_offset: number | null;
  weekly: boolean;
  strict: boolean;
  fresh: boolean;
}

export interface BattleListResponse {
  server: AlbionServer;
  scope: BattleScope | string;
  battles: BattleSummaryItem[];
  cached: boolean;
  warning: "partial" | "empty" | "saved" | null;
  delayed_since: string | null;
  next_page: BattlePage | null;
}

export interface BattleGuildStat {
  guild_id: string;
  guild_name: string;
  alliance_id: string | null;
  alliance_name: string | null;
  players: number;
  kills: number;
  deaths: number;
  kd_ratio: number;
  kill_fame: number;
}

export interface BattlePlayerMvp {
  id: string;
  name: string;
  guild_id: string | null;
  guild_name: string | null;
  alliance_name: string | null;
  kills: number;
  deaths: number;
  kill_fame: number;
}

export interface BattleWeapon {
  name: string;
  guild: string | null;
  alliance: string | null;
  weapon: string;
  quality: number;
}

export interface BattleKillDetail {
  victim_inventory: VictimInventoryItem[];
  assists: KillAssist[];
  group_members: KillGroupMember[];
  summary: BattleNotableKill;
  killer_equipment: KillboardEquipment;
  victim_equipment: KillboardEquipment;
}

export interface BattleDetail {
  weapons: BattleWeapon[];
  id: number;
  server: AlbionServer;
  start_time: string;
  end_time: string;
  duration_secs: number;
  total_fame: number;
  total_kills: number;
  total_players: number;
  matchup_label: string;
  side_a: BattleSideSummary | null;
  side_b: BattleSideSummary | null;
  other_sides_count: number;
  guilds: BattleGuildStat[];
  top_killers: BattlePlayerMvp[];
  top_fame: BattlePlayerMvp[];
  cached: boolean;
}

export interface BattleNotableKill {
  weapons: BattleWeapon[];
  event_id: number;
  timestamp: string;
  killer_name: string;
  killer_guild: string | null;
  killer_alliance: string | null;
  killer_weapon: string | null;
  killer_weapon_quality: number;
  killer_ip: number;
  victim_name: string;
  victim_guild: string | null;
  victim_alliance: string | null;
  victim_weapon: string | null;
  victim_weapon_quality: number;
  victim_ip: number;
  kill_fame: number;
  participants: number;
  reported_participants: number;
}

export interface BattleNotableKillsResponse {
  battle_id: number;
  server: AlbionServer;
  kills: BattleNotableKill[];
  cached: boolean;
}

export interface AlbionNewsResponse {
  items: AlbionNewsItem[];
  cached: boolean;
  is_fallback: boolean;
  fetched_at_utc: string;
  source_label: string;
}

export interface TranslateNewsResult {
  texts: string[];
  cached: boolean;
  provider: string;
}

export interface NewsArticleBodyResult {
  body_blocks: NewsBodyBlock[];
  image_url: string | null;
  source: string;
  is_spanish: boolean;
  blocked: boolean;
  cached: boolean;
}

export type ServerAvailability = "online" | "maintenance" | "unknown";

export interface RegionServerStatus {
  server: AlbionServer;
  status: ServerAvailability;
  raw_status: string;
  message: string;
  checked_at_utc: string;
}

export interface AllServersStatusResponse {
  americas: RegionServerStatus;
  europe: RegionServerStatus;
  asia: RegionServerStatus;
  cached: boolean;
  checked_at_utc: string;
}

export type RecipeSource = "live" | "cached" | "verified_embedded";

export interface CraftingMaterial {
  item_id: string;
  name_en: string;
  name_es: string;
  quantity: number;
  returnable: boolean;
}

export interface CraftingRecipe {
  item_id: string;
  base_item_id: string;
  name_en: string;
  name_es: string;
  tier: number;
  enchantment: number;
  category: string;
  bonus_city: string | null;
  bonus_pct: number;
  amount_crafted: number;
  item_value: number;
  base_focus_cost: number;
  silver_cost: number;
  materials: CraftingMaterial[];
  source: RecipeSource;
}

export interface RecipeCatalogStatus {
  total_recipes: number;
  source: RecipeSource;
  updated_at: number | null;
  warning: string | null;
}

export interface CraftingMaterialInput {
  item_id: string;
  quantity: number;
  returnable: boolean;
  unit_price_silver: number;
}

export interface CraftingProfitInput {
  total_fce: number;
  island: boolean;
  comparison_prices: number[];
  journal: {
    tier: number;
    fame_per_craft: number;
    empty_price: number;
    filled_price: number;
  } | null;
  crafts: number;
  amount_crafted: number;
  item_value: number;
  base_focus_cost: number;
  focus_per_craft_override: number | null;
  recipe_silver_cost: number;
  crafting_city: string;
  bonus_city: string | null;
  bonus_pct: number;
  use_focus: boolean;
  rrr_override_pct: number | null;
  station_fee_per_100: number;
  sell_unit_price_silver: number;
  premium_tax: boolean;
  include_setup_fee: boolean;
  materials: CraftingMaterialInput[];
  daily_bonus_pct?: number;
  ho_power_level?: number;
  ho_zone_quality?: number;
  ho_biome?: string | null;
}

export interface CraftingMaterialBreakdown {
  item_id: string;
  raw_total_qty: number;
  effective_qty: number;
  returnable: boolean;
  unit_price_silver: number;
  subtotal_silver: number;
}

export interface CraftingProfitReport {
  focus_per_craft: number;
  break_even_sell_price: number;
  journal_fame_threshold: number;
  journal_yield: number;
  journal_remaining_fame: number;
  journal_profit: number;
  comparison_profits: number[];
  ho_generalist_pct: number;
  ho_specialist_pct: number;
  ho_quality_pct: number;
  crafts: number;
  total_output_units: number;
  city_bonus_active: boolean;
  has_returnable_materials: boolean;
  total_production_bonus_pct: number;
  effective_rrr_pct: number;
  materials_cost_silver: number;
  station_fee_silver: number;
  recipe_silver_total: number;
  total_cost_silver: number;
  gross_revenue_silver: number;
  market_tax_pct: number;
  setup_fee_pct: number;
  tax_and_setup_silver: number;
  net_revenue_silver: number;
  net_profit: number;
  net_profit_per_item: number;
  roi_percent: number;
  total_focus_used: number;
  focus_profit_gain_silver: number;
  silver_per_focus: number | null;
  materials: CraftingMaterialBreakdown[];
}
