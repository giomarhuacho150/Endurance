import {
    Check,
    ChevronDown,
    Coins,
    Copy,
    Crown,
    Download,
    Eye,
    Image as ImageIcon,
    Minus,
    Plus,
    ReceiptText,
    Save,
    Trash2,
    User,
    UserMinus,
    X,
} from "lucide-react";
import { Activity, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { loadReceiptBackground, saveReceiptBackground, type ReceiptBackgroundPref } from "../lib/bannerCatalog";
import { activityLabel, formatSilver, TEXT } from "../lib/i18n";
import { ACTIVITIES, addUnnamedPlayers, buildInitialRoster, guildDepositOnly, loadGuildPresets, saveGuildPreset, splitPot, type SplitCost, PRESETS } from "../lib/presets";
import { preloadBannerGallery } from "../lib/profileShowcase";
import { downloadReceiptPng } from "../lib/receiptPng";
import {
    buildSavePayload,
    formatParticipantAdjustment,
    formatReceiptDiscordText,
    generateFolioId,
    participantRoleLabel,
    pendingPlayerNames,
    type FineDestinationMode,
    type ReceiptMissingPlayer,
    type SplitParticipantInputRow,
    type SplitReceiptData,
} from "../lib/splitReceipt";
import { api, copyToClipboard, exportFolderNotice } from "../lib/tauri";
import { personalLoot } from "../lib/zvz";
import { createZvZParty, exampleChest } from "../lib/zvzExample";
import type {
    ActivityProfile,
    AlbionServer,
    Language,
    NontradableTotal,
    PingSplitRecord,
    RepairsOrder,
    RoleBonus,
    SplitInput,
    SplitParticipantRole,
    SplitResult,
} from "../types/endurance";
import { GlassSelect } from "./GlassSelect";
import { ReceiptBannerEditorModal } from "./ReceiptBannerEditorModal";
import { SilverInput } from "./SilverInput";
import { SplitChest, type SplitChestSnapshot } from "./SplitChest";
import { ActivityBackdrop, SplitSummaryCard } from "./SplitReceiptPreview";
import { SlidingIndicator } from "./TopNav";

const step = "endurance-press rounded-md p-1.5 hover:bg-white/10 disabled:opacity-35";

function ObjectiveCounter({
    count,
    language,
    onChange,
}: {
    count: number;
    language: Language;
    onChange: (delta: number) => void;
}) {
    const t = TEXT[language];
    return (
        <div className="flex items-center gap-1 text-[13px] text-zinc-300">
            <span className="mr-1">{t.officerObjectives}</span>
            <button
                type="button"
                className={step}
                disabled={count <= 0}
                aria-label={t.officerOneLess}
                onClick={() => onChange(-1)}
            >
                <Minus size={15} />
            </button>
            <output className="font-display min-w-5 text-center text-base font-semibold tabular-nums text-zinc-50">
                {count}
            </output>
            <button type="button" className={step} aria-label={t.officerOneMore} onClick={() => onChange(1)}>
                <Plus size={15} />
            </button>
        </div>
    );
}

interface LootSplitStudioProps {
    chest: SplitChestSnapshot;
    guildName?: string;
    language: Language;
    server?: AlbionServer;
    contentTitle: string;
    activity: ActivityProfile;
    initialChestSilver: number;
    initialParticipantNames?: string[];
    missingPlayers: ReceiptMissingPlayer[];
    onClose: () => void;
    allowExample?: boolean;
    onClearSample?: () => void;
    onSplitSaved?: (record: PingSplitRecord) => void;
}

function formatUtcStamp(date: Date): string {
    const yyyy = date.getUTCFullYear();
    const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(date.getUTCDate()).padStart(2, "0");
    const hh = String(date.getUTCHours()).padStart(2, "0");
    const min = String(date.getUTCMinutes()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd} · ${hh}:${min} UTC`;
}

function createSplitId(): string {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return crypto.randomUUID();
    }
    return `ping-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

const field = "flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-zinc-400";
const control =
    "font-display h-full w-full min-w-0 flex-1 bg-transparent px-2.5 text-[16px] font-semibold text-zinc-100 outline-none placeholder:text-zinc-400";
const noBonus: RoleBonus = { kind: "percent", bps: 0 };
const roleIcons = { member: User, caller: Crown, scout: Eye, excluded: UserMinus };
const roles: SplitParticipantRole[] = ["member", "caller", "scout", "excluded"];

function Percentage({ value, label, onChange, max = 100 }: {
    value: number;
    label: string;
    onChange: (value: number) => void;
    max?: number;
}) {
    const [draft, setDraft] = useState<string | null>(null);
    return (
        <input
            type="text"
            inputMode="decimal"
            aria-label={label}
            className={control}
            value={draft ?? (value || "")}
            placeholder="0"
            onBlur={() => setDraft(null)}
            onChange={event => {
                const raw = event.target.value;
                if (!/^\d{0,3}([.,]\d{0,2})?$/.test(raw)) return;
                const next = Number(raw.replace(",", ".")) || 0;
                if (next > max) return;
                setDraft(raw);
                onChange(next);
            }}
        />
    );
}

function Amount({
    language,
    label,
    value,
    onChange,
}: {
    language: Language;
    label: string;
    value: RoleBonus;
    onChange: (value: RoleBonus) => void;
}) {
    const es = language === "es";
    return (
        <div className="flex h-11 min-w-0 items-center rounded-lg border border-white/[0.12] bg-black/26 pr-1 focus-within:border-white/40 focus-within:ring-2 focus-within:ring-white/15">
            {value.kind === "percent" ? (
                <Percentage
                    label={label}
                    value={value.bps / 100}
                    onChange={n => onChange({ kind: "percent", bps: Math.round(n * 100) })}
                />
            ) : (
                <SilverInput
                    language={language}
                    ariaLabel={label}
                    value={value.amount_silver}
                    onChange={n => onChange({ kind: "fixed", amount_silver: n })}
                    className={control}
                />
            )}
            <div
                role="group"
                aria-label={(es ? "Unidad · " : "Unit · ") + label}
                className="flex shrink-0 rounded-md bg-white/[0.04] p-0.5"
            >
                {(["percent", "fixed"] as const).map(kind => (
                    <button
                        type="button"
                        key={kind}
                        aria-pressed={kind === value.kind}
                        onClick={() => {
                            if (value.kind !== kind)
                                onChange(kind === "fixed" ? { kind, amount_silver: 0 } : { kind, bps: 0 });
                        }}
                        className="h-7 min-w-7 rounded px-1.5 text-[11px] font-semibold text-zinc-400 hover:text-white"
                    >
                        {kind === "percent" ? "%" : es ? "Fijo" : "Fixed"}
                    </button>
                ))}
            </div>
        </div>
    );
}

function Money({
    label,
    language,
    value,
    onChange,
    hero,
}: {
    label: string;
    language: Language;
    value: number;
    onChange: (amount: number) => void;
    hero?: boolean;
}) {
    return (
        <div
            className={`flex min-w-0 items-center gap-1 rounded-lg border bg-black/26 px-3 focus-within:border-white/40 focus-within:ring-2 focus-within:ring-white/15 ${hero ? "h-11 border-white/[0.24]" : "h-11 border-white/[0.12]"}`}
        >
            <Coins aria-hidden size={20} className="shrink-0 text-ice" />
            <SilverInput
                language={language}
                value={value}
                onChange={onChange}
                autoFocus={hero}
                ariaLabel={label}
                className={control + (hero ? " !text-[22px] !text-ice" : "")}
            />
            <span className="rounded-full bg-white/[0.07] px-2 py-1 text-[11px] text-zinc-300">
                {language === "es" ? "plata" : "silver"}
            </span>
        </div>
    );
}

function Fine({
    player,
    language,
    onChange,
}: {
    player: SplitParticipantInputRow;
    language: Language;
    onChange: (patch: Partial<SplitParticipantInputRow>) => void;
}) {
    const es = language === "es";
    const [expanded, setExpanded] = useState(false);
    if (!expanded && !player.penaltyValue)
        return (
            <button
                type="button"
                onClick={() => setExpanded(true)}
                className="inline-flex items-center gap-1 justify-self-start rounded-full border border-white/[0.1] px-3 py-1.5 text-xs font-medium text-zinc-300 hover:bg-white/[0.09] hover:text-white"
            >
                <Plus size={13} />
                {es ? "Multa" : "Fine"}
            </button>
        );
    return (
        <div className="flex min-w-0 items-center gap-1 [&_input]:text-crimson">
            <Amount
                language={language}
                label={(es ? "Multa · " : "Fine · ") + player.name}
                value={
                    player.penaltyKind === "percent"
                        ? { kind: "percent", bps: Math.round(player.penaltyValue * 100) }
                        : { kind: "fixed", amount_silver: player.penaltyValue }
                }
                onChange={v =>
                    onChange({
                        penaltyKind: v.kind,
                        penaltyValue: v.kind === "percent" ? v.bps / 100 : v.amount_silver,
                    })
                }
            />
            <button
                className="shrink-0 text-zinc-400 hover:text-white"
                type="button"
                aria-label={(es ? "Quitar multa de " : "Remove fine for ") + player.name}
                onClick={() => {
                    onChange({ penaltyKind: "none", penaltyValue: 0, penaltyReason: "" });
                    setExpanded(false);
                }}
            >
                <X size={15} />
            </button>
        </div>
    );
}

export function LootSplitStudio(props: LootSplitStudioProps) {
    const [demo, setDemo] = useState<LootSplitStudioProps>();
    function loadSample() {
        const party = createZvZParty();
        const chest = exampleChest(props.language, party);
        setDemo({
            language: props.language,
            server: props.server,
            chest: { ...chest, initialReview: true },
            activity: chest.activity,
            guildName: chest.guildName,
            contentTitle: TEXT[props.language].roamingSample,
            initialParticipantNames: chest.guild,
            initialChestSilver: party.silver,
            missingPlayers: [],
            onClose: () => setDemo(undefined),
        });
    }
    return (
        <>
            <Activity mode={demo ? "hidden" : "visible"}>
                <StudioDraft {...props} onLoadSample={loadSample} />
            </Activity>
            {demo && <StudioDraft {...demo} onLoadSample={loadSample} />}
        </>
    );
}

function StudioDraft({
    language,
    server,
    guildName,
    contentTitle: initialTitle,
    activity,
    initialChestSilver,
    initialParticipantNames,
    missingPlayers: initialMissing,
    chest,
    onClose,
    allowExample,
    onClearSample,
    onSplitSaved,
    onLoadSample,
}: LootSplitStudioProps & { onLoadSample: () => void }) {
    const es = language === "es";
    const t = TEXT[language];
    const sample = chest.sample === true;
    const [review, setReview] = useState(chest.initialReview ?? false);
    const [objectives, setObjectives] = useState(chest.objectives ?? 0);
    const [personal, setPersonal] = useState(() => personalLoot(chest.members));
    const [manualBags, setManualBags] = useState<Record<string, number>>({});
    const [deductBags, setDeductBags] = useState(false);
    const balances = useMemo(() => new Map(personal.map(p => [p.player_name.toLowerCase(), p.silver])), [personal]);
    const [missingPlayers, setMissingPlayers] = useState(initialMissing);
    const dialog = useRef<HTMLDialogElement>(null);
    const returnToSplit = useCallback(() => {
        setReview(false);
        dialog.current?.querySelector<HTMLButtonElement>("#studio-tab-0")?.focus();
    }, []);
    useEffect(() => {
        const modal = dialog.current!;
        modal.showModal();
        return () => modal.close();
    }, []);
    const [recordId] = useState(createSplitId);
    const [utcStamp] = useState(() => formatUtcStamp(new Date()));
    const [studioActivity, setStudioActivity] = useState<ActivityProfile>(activity);
    const preset = PRESETS[studioActivity];
    const contentTitle =
        activity === studioActivity ? initialTitle : activityLabel(studioActivity, language) + " · " + utcStamp;
    const worldBoss = studioActivity === "world_boss";
    const roleLabel = (role: SplitParticipantRole) => participantRoleLabel(role, language);
    const cta = studioActivity === "zvz";
    const availableRoles = cta ? roles.filter(role => role !== "scout") : roles;
    const [sale, setSale] = useState<number | null>(null);
    const [costs, setCosts] = useState<SplitCost[]>([]);
    const { gross: chestSilver, fixedCosts, valid: validPot, netPot } = splitPot(initialChestSilver, sale, costs);
    const [customPresets, setCustomPresets] = useState(loadGuildPresets);
    const [presetName, setPresetName] = useState("");
    function changePreset(name: string, bps: number | null) {
        try {
            setCustomPresets(saveGuildPreset(customPresets, name, bps));
            setPresetName("");
            setNotice("");
        } catch {
            setNotice(es ? "No se pudo guardar el preset local." : "Unable to save the local preset.");
        }
    }
    const costsLabel = es ? "Gastos / costos fijos" : "Fixed costs";
    const [bankRepair, setBankRepair] = useState(0);
    const [advancedOpen, setAdvancedOpen] = useState<boolean>();
    const [tax, setTax] = useState<RoleBonus>({ kind: "percent", bps: preset.reserveBps });
    const [addRole, setAddRole] = useState<SplitParticipantRole>("member");
    function selectActivity(next: ActivityProfile) {
        if (next === studioActivity) return;
        const defaults = PRESETS[next];
        setStudioActivity(next);
        setPresetName("");
        setTax({ kind: "percent", bps: defaults.reserveBps });
        setAdvancedOpen(undefined);
        setAddRole("member");
    }
    const guildOnly = guildDepositOnly(tax);
    const fixedTax = tax.kind === "fixed" ? tax.amount_silver : 0;
    const [repairsOrder, setRepairsOrder] = useState<RepairsOrder>("before_tax");
    const [callerBonus, setCallerBonus] = useState<RoleBonus>({
        kind: "percent",
        bps: 0,
    });
    const [scoutBonus, setScoutBonus] = useState<RoleBonus>({
        kind: "percent",
        bps: 0,
    });
    const [fineDestination, setFineDestination] = useState<FineDestinationMode>("redistribute");
    const [roster, setRoster] = useState(() =>
        buildInitialRoster(
            initialParticipantNames?.length ? initialParticipantNames : chest.members.map(m => m.player_name),
        ),
    );
    // Keep the payout index stable for copy, edits and rounding while surfacing pending players.
    const displayRoster = useMemo(() => {
        const pending = pendingPlayerNames(missingPlayers);
        return roster
            .map((player, index) => ({ player, index, missing: pending.has(player.id) }))
            .sort((a, b) => Number(b.missing) - Number(a.missing));
    }, [roster, missingPlayers]);
    const syncAudit = useCallback((pending: ReceiptMissingPlayer[], bound: NontradableTotal[]) => {
        setMissingPlayers(pending);
        setPersonal(bound);
    }, []);
    const activeParty = useMemo(() => buildInitialRoster(chest.activeParty), [chest.activeParty]);
    const newMembers = activeParty.filter(p => !roster.some(row => row.id === p.id));
    // Preserve the draft for when the role is assigned. Only effective shares
    // cross IPC and travel into the receipt, history and exports.
    const appliedCaller = !guildOnly && roster.some(p => p.role === "caller") ? callerBonus : noBonus;
    const appliedScout = !guildOnly && roster.some(p => p.role === "scout") ? scoutBonus : noBonus;
    const [draft, setDraft] = useState("");
    const [byCount, setByCount] = useState(false);
    const [slots, setSlots] = useState("");
    const validCount = Number.isSafeInteger(Number(slots)) && Number(slots) > 0;
    function submitPlayers() {
        if (!byCount) {
            if (draft.trim()) addPlayers(draft);
        } else if (validCount) {
            setRoster(addUnnamedPlayers(roster, Number(slots), t.unnamedMember, addRole));
            setSlots("");
            setNotice("");
        }
    }
    const amounts = useMemo(
        () =>
            new Map(
                roster.map(p => [
                    p.id,
                    Object.prototype.hasOwnProperty.call(manualBags, p.id)
                        ? manualBags[p.id]
                        : (balances.get(p.id) ?? 0),
                ]),
            ),
        [roster, manualBags, balances],
    );
    const [exporting, setExporting] = useState<"discord" | "png" | null>(null);
    const [saving, setSaving] = useState(false);
    const [notice, setNotice] = useState("");
    const [receiptBg, setReceiptBg] = useState<ReceiptBackgroundPref>(() => loadReceiptBackground());
    const [receiptBgModalOpen, setReceiptBgModalOpen] = useState(false);
    const saved = useRef("");
    const operation = useRef(false);
    const copyingPayout = useRef(false);
    const calculation = useMemo(
        () => ({}),
        [language, server, guildName, contentTitle, objectives, chestSilver, costs, sale],
    );
    const included = guildOnly ? roster.length : roster.filter(p => p.role !== "excluded").length;
    const canCalculate = guildOnly || included > 0;
    const [response, setResponse] = useState<{
        calculation: object;
        input: SplitInput;
        missingPlayers: ReceiptMissingPlayer[];
        receipt?: SplitReceiptData;
        error?: string;
    }>();

    const repairLabel = studioActivity === "ganking" ? t.presetMounts : t.presetRepairs;
    const taxLabel = worldBoss || studioActivity === "zvz" ? t.presetReserve : t.presetTax;
    const input = useMemo<SplitInput>(
        () => ({
            session_title: contentTitle,
            activity: studioActivity,
            valuation: {
                mode: "manual_closed_price",
                closed_silver: netPot,
            },
            expenses: [
                { label: repairLabel, amount_silver: bankRepair, reimburse_to: null },
                // The engine accepts basis points for variable tax and explicit costs for flat reserves.
                ...(fixedTax
                    ? [
                          {
                              label: taxLabel,
                              amount_silver: fixedTax,
                              reimburse_to: null,
                          },
                      ]
                    : []),
            ],
            repairs_order: repairsOrder,
            guild_tax_bps: tax.kind === "percent" ? tax.bps : 0,
            caller_bonus: appliedCaller,
            scout_bonus: appliedScout,
            deduct_nontradable_silver: !guildOnly && deductBags,
            nontradable_silver_by_player: guildOnly
                ? {}
                : Object.fromEntries(
                      roster
                          .filter(p => p.role !== "excluded" && amounts.get(p.id))
                          .map(p => [p.name, amounts.get(p.id) ?? 0]),
                  ),
            fine_destination: fineDestination === "guild_bank" ? "guild_fund" : "redistribute_to_party",
            participants: guildOnly
                ? []
                : roster.map(row => ({
                      player_name: row.name,
                      role: row.role,
                      pay_mode: {
                          kind: "weighted_share",
                          weight_bps: row.weightBps ?? 10_000,
                          minutes_played: 1,
                      },
                      fines:
                          row.role === "excluded" || !row.penaltyValue
                              ? []
                              : [
                                    {
                                        reason: row.penaltyReason,
                                        amount_silver: row.penaltyKind === "fixed" ? row.penaltyValue : 0,
                                        percent_bps:
                                            row.penaltyKind === "percent" ? Math.round(row.penaltyValue * 100) : 0,
                                    },
                                ],
                  })),
        }),
        [
            contentTitle,
            studioActivity,
            repairLabel,
            taxLabel,
            netPot,
            bankRepair,
            repairsOrder,
            tax,
            guildOnly,
            fixedTax,
            appliedCaller,
            appliedScout,
            fineDestination,
            amounts,
            deductBags,
            roster,
        ],
    );

    useEffect(() => {
        if (!canCalculate) return;
        if (
            !validPot || ![bankRepair, fixedTax].every(value => Number.isSafeInteger(value) && value >= 0)
        ) {
            setResponse({
                calculation,
                input,
                missingPlayers,
                error: es
                    ? "Usa importes enteros. Los gastos fijos no pueden superar el bote bruto."
                    : "Use whole amounts. Fixed costs cannot exceed the gross pot.",
            });
            return;
        }
        if (fixedTax && fixedTax > netPot - (repairsOrder === "before_tax" ? bankRepair : 0)) {
            setResponse({
                calculation,
                input,
                missingPlayers,
                error: es
                    ? "No queda suficiente plata para el impuesto fijo."
                    : "Insufficient silver for the fixed tax.",
            });
            return;
        }
        let active = true;
        function toReceipt(result: SplitResult): SplitReceiptData {
            if (
                fixedCosts + result.expenses_total_silver + result.total_guild_silver +
                    result.payouts.reduce((sum, p) => sum + p.net_payout_silver, 0) !== chestSilver ||
                result.payouts.length !== input.participants.length ||
                result.payouts.some(
                    (p, i) =>
                        p.player_name !== roster[i]?.name ||
                        !Number.isSafeInteger(p.net_payout_silver) ||
                        p.net_payout_silver < 0 || (p.role === "excluded" && p.net_payout_silver !== 0),
                )
            ) {
                throw new Error(es ? "Revisa los jugadores y los pagos." : "Check players and payouts.");
            }
            // The native PNG shows a base amount. With weights this is one 100% share.
            const totalWeight = result.payouts.reduce((sum, p) =>
                sum + (p.role === "member" || p.role === "caller" ? p.weight_bps : 0), 0);
            const base = totalWeight ? Number(BigInt(result.weighted_pool_silver) * 10000n / BigInt(totalWeight)) : 0;
            return {
                folioId: generateFolioId(recordId),
                guildOnly,
                zone: chest.zone ?? undefined,
                guildName,
                remainder: result.rounding_remainder_silver,
                roundingDistributed: result.rounding_distributed_silver,
                server,
                title: contentTitle,
                activity: studioActivity,
                utcStamp,
                objectives: preset.objectives ? objectives : undefined,
                nontradableToGuild: result.nontradable_to_guild_silver,
                missingPlayers,
                repairsOrder,
                gross: chestSilver,
                edited: sale !== null,
                costs,
                guildBps: tax.kind === "percent" ? tax.bps : undefined,
                fixedCosts,
                repair: result.expenses_total_silver - fixedTax,
                guildTax: result.guild_tax_silver + fixedTax,
                uncoveredExpenses: result.uncovered_expenses_silver,
                totalDeductions: result.total_deductions_silver + (chestSilver - netPot),
                netAfterRepair: result.net_after_expenses_silver + fixedTax,
                players: included,
                callerPct: appliedCaller.kind === "percent" ? appliedCaller.bps / 100 : 0,
                callerSilver: result.caller_bonus_silver,
                scoutPct: appliedScout.kind === "percent" ? appliedScout.bps / 100 : 0,
                activeScouts: result.scout_count,
                scoutsTotalSilver: result.scout_bonus_silver,
                perScoutSilver: result.per_scout_bonus_silver,
                distributable: result.total_players_payout_silver,
                perPerson: Number.isSafeInteger(base) ? base : result.base_per_person_silver,
                fineDestination: result.fine_destination === "guild_fund" ? "guild_bank" : "redistribute",
                totalPenaltiesSilver: result.fines_collected_silver,
                penaltiesToGuildBank: result.fines_to_guild_silver,
                penaltiesRedistributed: result.fines_redistributed_silver,
                participants: result.payouts.map((p, i) => ({
                    name: p.player_name,
                    weightBps: p.role === "excluded" || p.role === "scout" ? undefined : roster[i].weightBps,
                    role: p.role,
                    basePayout: p.base_payout_silver,
                    roleBonusSilver: p.role_bonus_silver,
                    nontradableDeducted: p.nontradable_deducted_silver,
                    penaltySilver: p.fines_applied_silver,
                    unpaidDebt: p.unpaid_fine_debt_silver,
                    penaltyKind: roster[i].penaltyKind,
                    penaltyValue: roster[i].penaltyValue,
                    penaltyReason: roster[i].penaltyReason,
                    bonusSilver: p.fine_bonus_silver,
                    finalPayout: p.net_payout_silver,
                })),
            };
        }
        void api
            .calculateSplit(input, language, false)
            .then(({ result }) => {
                if (active) setResponse({ calculation, input, missingPlayers, receipt: toReceipt(result) });
            })
            .catch(error => {
                if (active)
                    setResponse({
                        calculation,
                        input,
                        missingPlayers,
                        error: es ? String(error) : "Check the available silver and role bonuses.",
                    });
            });
        return () => {
            active = false;
        };
    }, [
        calculation,
        input,
        fixedTax,
        bankRepair,
        chestSilver,
        fixedCosts,
        validPot, sale, costs, tax,
        netPot,
        language,
        es,
        recordId,
        guildName,
        server,
        contentTitle,
        studioActivity,
        preset,
        objectives,
        utcStamp,
        missingPlayers,
        repairsOrder,
        included,
        canCalculate,
        guildOnly,
        chest.zone,
        appliedCaller,
        appliedScout,
        roster,
    ]);

    // Keep the preview stable while IPC is pending. Only the exact request
    // currently on screen can be saved or exported.
    const current =
        response?.calculation === calculation && response.input === input && response.missingPlayers === missingPlayers;
    const preview = canCalculate && response?.receipt?.guildOnly === guildOnly ? response.receipt : null;
    const previewWithBg = useMemo(() => (preview ? { ...preview, background: receiptBg } : null), [preview, receiptBg]);
    const data = current && previewWithBg ? previewWithBg : null;
    const currentReceipt = useRef(data);
    currentReceipt.current = data;
    const valid = !!data && data.gross > 0;
    async function save(receipt: SplitReceiptData) {
        if (sample) return false;
        try {
            const payload = buildSavePayload(recordId, receipt, formatReceiptDiscordText(receipt, language));
            const key = JSON.stringify(payload);
            if (saved.current === key) return true;
            setSaving(true);
            setNotice("");
            const record = await api.savePingSplit(payload);
            saved.current = key;
            onSplitSaved?.(record);
            return true;
        } catch {
            setNotice(es ? "No se pudo guardar el reparto." : "Could not save split.");
            return false;
        } finally {
            setSaving(false);
        }
    }

    const [exported, setExported] = useState<"discord" | "png" | null>(null);
    const [copiedRow, setCopiedRow] = useState<number | null>(null);
    useEffect(() => {
        setExported(null);
        setCopiedRow(null);
    }, [data]);
    useEffect(() => {
        if (!exported) return;
        const timer = setTimeout(() => setExported(null), 2500);
        return () => clearTimeout(timer);
    }, [exported]);
    useEffect(() => {
        if (copiedRow === null) return;
        const timer = setTimeout(() => setCopiedRow(null), 1500);
        return () => clearTimeout(timer);
    }, [copiedRow]);

    async function saveAndClose() {
        if (sample || !data || !valid || operation.current) return;
        operation.current = true;
        try {
            if (await save(data)) onClose();
        } finally {
            operation.current = false;
        }
    }

    async function exportReceipt(kind: "discord" | "png") {
        if (!data || !valid || operation.current || exported === kind || copyingPayout.current) return;
        operation.current = true;
        setExporting(kind);
        setExported(null);
        try {
            const ok =
                kind === "png"
                    ? await downloadReceiptPng(data, language)
                    : await copyToClipboard(formatReceiptDiscordText(data, language));
            if (!ok) throw new Error();
            if (sample || (await save(data))) {
                setExported(kind);
                setNotice(exportFolderNotice(ok, es));
            }
        } catch {
            setNotice(es ? "No se pudo exportar el comprobante." : "Could not export receipt.");
        } finally {
            operation.current = false;
            setExporting(null);
        }
    }

    async function copyPayout(index: number, amount: number) {
        if (!data || operation.current || copyingPayout.current) return;
        copyingPayout.current = true;
        setCopiedRow(null);
        try {
            const ok = await copyToClipboard(String(amount));
            if (currentReceipt.current !== data) return;
            if (ok) setCopiedRow(index);
            else setNotice(TEXT[language].copyAmountError);
        } finally {
            copyingPayout.current = false;
        }
    }

    function addPlayers(text: string) {
        const candidates = buildInitialRoster(text.split(/[\r\n,;\t]+/));
        if (candidates.some(p => p.name.length > 128)) {
            setNotice(es ? "Revisa los nombres demasiado largos." : "Check overly long names.");
            return;
        }
        const existing = new Set(roster.map(player => player.id));
        const added = candidates.filter(p => !existing.has(p.id)).map(p => ({ ...p, role: addRole }));
        setNotice(added.length ? "" : es ? "Revisa los nombres repetidos." : "Check for duplicate names.");
        setRoster([...roster, ...added]);
        setDraft("");
    }

    function update(id: string, patch: Partial<SplitParticipantInputRow>) {
        setRoster(roster.map(row => (row.id === id ? { ...row, ...patch } : row)));
    }
    const grossLabel = es ? "Valor real vendido" : "Actual sale price";
    function autoSplit() {
        setRoster(buildInitialRoster(roster.map(row => row.name)));
        setBankRepair(0);
        setRepairsOrder("before_tax");
        setCallerBonus(noBonus);
        setScoutBonus(noBonus);
        setTax(noBonus);
        setDeductBags(false);
        setManualBags({});
        setFineDestination("redistribute");
        setAddRole("member");
        setAdvancedOpen(false);
        setExported(null);
        setNotice(t.quickDone);
        returnToSplit();
    }
    const showScoutBonus = !cta || (scoutBonus.kind === "percent" ? scoutBonus.bps : scoutBonus.amount_silver) > 0;
    const showBags = preset.bags || personal.length > 0 || deductBags;
    const addLabel = t.presetAdd;
    const busy = saving || !!exporting;
    const hasFines = roster.some(p => p.penaltyValue > 0 && p.role !== "excluded");
    const otherAdjustments =
        bankRepair > 0 ||
        repairsOrder !== "before_tax" ||
        deductBags ||
        fineDestination !== "redistribute" ||
        hasFines ||
        [callerBonus, scoutBonus].some(value => value.kind === "fixed" || value.bps !== 0);
    const adjusted = otherAdjustments || tax.kind !== "percent" || tax.bps !== 0;
    const advanced = advancedOpen ?? (adjusted && !guildOnly);
    const grid = advanced
        ? "grid grid-cols-[minmax(124px,1fr)_116px_minmax(174px,0.8fr)_28px] @[650px]:grid-cols-[minmax(150px,1fr)_266px_minmax(174px,0.8fr)_28px] items-center gap-3"
        : "grid grid-cols-[minmax(120px,1fr)_140px_28px] @[650px]:grid-cols-[minmax(150px,1fr)_310px_28px] items-center gap-3";
    return (
        <dialog
            ref={dialog}
            aria-labelledby="split-title"
            onKeyDown={event => {
                if (event.key === "Escape" && event.repeat) event.preventDefault();
            }}
            onCancel={event => {
                if (event.target !== event.currentTarget || dialog.current?.querySelector("dialog[open]")) return;
                event.preventDefault();
                if (!busy && !receiptBgModalOpen) onClose();
            }}
            onMouseDown={event => {
                if (
                    event.target === event.currentTarget &&
                    !busy &&
                    !receiptBgModalOpen &&
                    !dialog.current?.querySelector("dialog[open]")
                ) {
                    onClose();
                }
            }}
            className="endurance-studio endurance-modal-dialog fixed inset-0 m-0 h-screen max-h-none w-screen max-w-none overflow-hidden border-0 bg-transparent px-6 py-5 text-zinc-100 tabular-nums"
        >
            <div aria-hidden="true" className="endurance-modal-scrim pointer-events-none fixed inset-0" />
            <div className="studio-workspace relative z-10 flex flex-col">
                <style>{`
          .endurance-studio {
            --color-inset: rgba(8, 12, 20, 0.34);
            --color-elevated: rgba(18, 24, 38, 0.48);
            --color-surface: rgba(14, 19, 30, 0.38);
          }
          .endurance-studio > div > header > [aria-hidden] {
            opacity: 0.34;
          }
          .endurance-studio .wl-input:focus {
            border-color: rgba(241, 245, 249, 0.42);
            box-shadow: var(--endurance-ice-halo);
          }
          .endurance-studio :is([role="group"], #studio-panel-1) button[aria-pressed="true"] {
            color: #ffffff;
            background: var(--endurance-ice-tint);
            box-shadow: var(--endurance-ice-rim), var(--endurance-ice-halo);
          }
          #studio-panel-1 > section {
            border-radius: 1rem;
          }
          #studio-panel-1 li:hover {
            background: rgb(255 255 255 / 6%);
          }
          #studio-panel-1 > section:last-child > p.flex-1:not([role]) {
            color: #d4d4d8;
            font-size: 15px;
            line-height: 1.65;
            padding-inline: 15%;
            text-wrap: balance;
          }
        `}</style>
                <header className="endurance-glass relative isolate flex shrink-0 items-center gap-4 rounded-2xl px-5 py-3 2xl:px-7 2xl:py-4">
                    {!review && <ActivityBackdrop activity={studioActivity} />}
                    <h1
                        id="split-title"
                        className="font-display flex shrink-0 items-center gap-2 text-[21px] font-semibold"
                    >
                        <Coins aria-hidden size={24} className="shrink-0 text-ice" />
                        {es ? "Repartir Loot" : "Split Loot"}
                    </h1>
                    <div
                        className="relative flex shrink-0 items-center gap-1 rounded-full border border-white/[0.12] bg-white/[0.05] p-1"
                        role="tablist"
                        aria-labelledby="split-title"
                    >
                        <SlidingIndicator active={String(review)} />
                        {[es ? "Reparto" : "Split", es ? "Ítems y cofre" : "Items and chest"].map((label, index) => (
                            <button
                                type="button"
                                key={label}
                                role="tab"
                                id={"studio-tab-" + index}
                                tabIndex={review === !!index ? 0 : -1}
                                aria-selected={review === !!index}
                                onKeyDown={e => {
                                    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                                        e.preventDefault();
                                        const next = dialog.current?.querySelector<HTMLButtonElement>(
                                            "#studio-tab-" + (1 - index),
                                        );
                                        next?.focus();
                                        next?.click();
                                    }
                                }}
                                aria-controls={"studio-panel-" + index}
                                disabled={busy}
                                onClick={() => setReview(!!index)}
                                className="endurance-press relative rounded-full px-4 py-1.5 text-[12.5px] font-semibold text-zinc-300 hover:text-white aria-selected:text-white"
                            >
                                {label}
                            </button>
                        ))}
                    </div>
                    <span className="min-w-0 truncate text-[13px] text-zinc-200">{contentTitle}</span>
                    <span className="ml-auto min-w-0 truncate text-xs text-zinc-300" role="status" title={notice}>
                        {notice}
                    </span>
                    {!guildOnly && (
                        <button
                            type="button"
                            onClick={autoSplit}
                            disabled={!roster.length || !chestSilver || busy}
                            title={t.quickSplitHint}
                            className="auto-split endurance-press shrink-0 rounded-lg bg-ice px-4 py-2 text-[13px] font-bold text-zinc-950 hover:bg-white disabled:opacity-40"
                        >
                            {t.quickSplit}
                        </button>
                    )}
                    {sample ? (
                        <button
                            type="button"
                            className="wl-btn-secondary flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-xs"
                            onClick={onClearSample ?? onClose}
                        >
                            {es ? "Salir del ejemplo" : "Exit sample"}
                        </button>
                    ) : (
                        !review && (
                            <button
                                type="button"
                                className="wl-btn-secondary flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-xs"
                                disabled={!valid || busy}
                                onClick={() => void saveAndClose()}
                            >
                                <Save size={14} />
                                {es ? "Guardar y cerrar" : "Save and close"}
                            </button>
                        )
                    )}
                    <button
                        type="button"
                        className="relative endurance-sunlight-hover rounded-md p-1.5 text-slate-300"
                        aria-label={es ? "Cerrar" : "Close"}
                        disabled={busy}
                        onClick={onClose}
                    >
                        <X size={19} />
                    </button>
                </header>
                <SplitChest
                    language={language}
                    active={review}
                    chest={chest}
                    selectedActivity={studioActivity}
                    objectives={preset.objectives ? objectives : 0}
                    onSync={syncAudit}
                    onLoadSample={allowExample ? onLoadSample : undefined}
                    onReturn={returnToSplit}
                />
                <div
                    id="studio-panel-0"
                    role="tabpanel"
                    aria-labelledby="studio-tab-0"
                    hidden={review}
                    className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] grid-cols-[minmax(0,60fr)_minmax(0,40fr)] gap-4 pt-4 2xl:gap-5 2xl:pt-5"
                >
                    <fieldset
                        disabled={busy}
                        className="flex min-h-0 min-w-0 flex-col gap-4 overflow-y-auto -m-2 p-2 2xl:gap-5"
                    >
                        <section className="endurance-glass shrink-0 rounded-2xl px-5 py-4 2xl:p-6">
                            <div className="grid grid-cols-2 items-start gap-5">
                                <div className={field}>
                                    <h2 className="font-display text-base font-semibold text-zinc-100">
                                        1. {t.activityPicker}
                                    </h2>
                                    <GlassSelect<ActivityProfile>
                                        label={t.activityPicker}
                                        value={studioActivity}
                                        options={ACTIVITIES.map(value => ({
                                            value,
                                            label: activityLabel(value, language),
                                        }))}
                                        onChange={selectActivity}
                                        className="min-h-11 text-[13px]"
                                    />
                                </div>
                                <div className={field}>
                                    <div className="flex flex-wrap items-baseline justify-between gap-1">
                                        <h2 className="font-display text-base font-semibold text-zinc-100">
                                            2. {t.splitPot}
                                        </h2>
                                        <span className="text-[11px]">
                                            {sale !== null ? grossLabel : sample ? t.localSample : es ? "Estimado" : "Estimated"}
                                        </span>
                                    </div>
                                    <Money language={language} value={chestSilver} label={grossLabel} hero onChange={setSale} />
                                    <button type="button" className="text-left text-xs text-sapphire disabled:text-zinc-400"
                                        disabled={sale === null} onClick={() => setSale(null)}>
                                        {es ? "Volver al estimado" : "Restore estimate"} · {formatSilver(initialChestSilver, language)}
                                    </button>
                                </div>
                            </div>
                            <div className="mt-4 space-y-2 text-sm">
                                <div className="flex flex-wrap justify-between gap-2">
                                    <span>{costsLabel} · {formatSilver(fixedCosts, language)}</span>
                                    <button type="button" className="text-sapphire"
                                        onClick={() => setCosts([...costs, { label: "", amount: 0 }])}>
                                        {es ? "+ Añadir gasto" : "+ Add expense"}
                                    </button>
                                </div>
                                {costs.map((cost, i) => (
                                    <div key={i} className="grid grid-cols-[1fr_1fr_auto] items-center gap-2">
                                        <input className="wl-input min-w-0 p-2" value={cost.label} maxLength={40}
                                            aria-label={(es ? "Concepto " : "Expense name ") + (i + 1)}
                                            placeholder={es ? "Reparaciones, consumibles…" : "Repairs, food…"}
                                            onChange={event => setCosts(costs.map(c => c === cost ? { ...c, label: event.target.value } : c))} />
                                        <Money language={language} label={cost.label || costsLabel + " " + (i + 1)}
                                            value={cost.amount}
                                            onChange={amount => setCosts(costs.map(c => c === cost ? { ...c, amount } : c))} />
                                        <button type="button" aria-label={(es ? "Eliminar gasto " : "Remove expense ") + (i + 1)}
                                            onClick={() => setCosts(costs.filter(c => c !== cost))}><Trash2 size={16} /></button>
                                    </div>
                                ))}
                                {costs.length > 0 && <p role="status" className={validPot ? "text-zinc-300" : "text-crimson"}>
                                    {validPot ? (es ? "Bote neto · " : "Net pot · ") + formatSilver(netPot, language)
                                        : es ? "Los gastos superan el bote." : "Expenses exceed the pot."}
                                </p>}
                            </div>
                            <div
                                className="mt-4 flex flex-wrap items-center gap-x-5 border-t border-white/10 pt-2"
                                role="group"
                                aria-label={t.splitDestination}
                            >
                                {([10_000, 0] as const).map(bps => (
                                    <button
                                        key={bps}
                                        type="button"
                                        aria-pressed={tax.kind === "percent" && tax.bps === bps}
                                        className="border-b border-transparent py-2 text-[13px] font-medium text-zinc-400 hover:text-white aria-pressed:border-sapphire aria-pressed:text-sapphire"
                                        onClick={() => setTax({ kind: "percent", bps })}
                                    >
                                        {bps ? t.presetBank : t.presetEqual}
                                    </button>
                                ))}
                                {guildOnly && (
                                    <span className="ml-auto text-xs text-zinc-300">
                                        {t.participantsTitle} · {included}
                                    </span>
                                )}
                            </div>
                            <div className="flex flex-wrap items-center gap-3 text-xs">
                                {customPresets.map(row => (
                                    <div key={row.name} className="flex items-center gap-1">
                                        <button type="button" className="rounded bg-white/10 p-2"
                                            onClick={() => { setTax({ kind: "percent", bps: row.bps }); setPresetName(row.name); setAdvancedOpen(true); }}>
                                            {row.name} · {row.bps / 100}%
                                        </button>
                                        <button type="button" aria-label={(es ? "Eliminar " : "Delete ") + row.name}
                                            onClick={() => changePreset(row.name, null)}><Trash2 size={14} /></button>
                                    </div>
                                ))}
                            </div>
                            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                                <button
                                    type="button"
                                    aria-expanded={advanced}
                                    aria-controls="split-advanced"
                                    onClick={() => setAdvancedOpen(!advanced)}
                                    className="flex items-center gap-2 py-1 text-[13px] font-medium text-zinc-300 hover:text-white"
                                >
                                    <ChevronDown size={15} className={advanced ? "rotate-180" : ""} />
                                    {t.advancedSplit}
                                    {!advanced && tax.kind === "percent" && tax.bps > 0 && (
                                        <span className="text-xs text-sapphire">
                                            {taxLabel} · {tax.bps / 100}%
                                        </span>
                                    )}
                                    {adjusted && <span className="size-1.5 rounded-full bg-sapphire" />}
                                </button>
                                {preset.objectives && (
                                    <ObjectiveCounter
                                        language={language}
                                        count={objectives}
                                        onChange={delta => setObjectives(count => Math.max(0, count + delta))}
                                    />
                                )}
                            </div>
                            <div id="split-advanced" hidden={!advanced} className="mt-3 border-t border-white/10 pt-3">
                                {!guildOnly && (
                                    <p className="mb-3 text-xs leading-relaxed text-zinc-300">{t[preset.hint]}</p>
                                )}
                                <div className="grid grid-cols-2 items-start gap-x-5 gap-y-4">
                                    <label className={field}>
                                        {repairLabel}
                                        <Money
                                            language={language}
                                            label={repairLabel}
                                            value={bankRepair}
                                            onChange={setBankRepair}
                                        />
                                    </label>
                                    {!guildOnly &&
                                        (["Caller", "Scout"] as const).map(role => {
                                            if (role === "Scout" && !showScoutBonus) return null;
                                            const bonus = role === "Caller" ? callerBonus : scoutBonus;
                                            const unit = bonus.kind === "percent" ? "%" : t.presetTaxAmount;
                                            const label =
                                                unit + " " + (role === "Caller" ? t.presetCaller : t.scoutRole);
                                            const unassigned =
                                                (bonus.kind === "percent" ? bonus.bps : bonus.amount_silver) > 0 &&
                                                !roster.some(p => p.role === role.toLowerCase());
                                            return (
                                                <div key={role} className={field}>
                                                    <span className="inline-flex items-center gap-1.5">
                                                        <img
                                                            src="/assets/icons/albion/icon_module_tax.png"
                                                            alt=""
                                                            width={16}
                                                            height={16}
                                                            draggable={false}
                                                            className="size-4 shrink-0 object-contain"
                                                        />
                                                        {label}
                                                    </span>
                                                    <Amount
                                                        language={language}
                                                        label={label}
                                                        value={bonus}
                                                        onChange={role === "Caller" ? setCallerBonus : setScoutBonus}
                                                    />
                                                    {unassigned && (
                                                        <p
                                                            role="status"
                                                            className="wl-animate-fade text-[11px] leading-snug text-zinc-400"
                                                        >
                                                            {bonus.kind === "percent"
                                                                ? role === "Caller"
                                                                    ? t.assignCallerPct
                                                                    : t.assignScoutPct
                                                                : role === "Caller"
                                                                  ? t.presetAssignCaller
                                                                  : t.presetAssignScout}
                                                        </p>
                                                    )}
                                                </div>
                                            );
                                        })}
                                </div>
                                {!guildOnly && showBags && (
                                    <div className="mt-4 border-t border-white/10 pt-3">
                                        <label className="flex items-center gap-2 text-[13px] text-zinc-200">
                                            <input
                                                type="checkbox"
                                                className="accent-zinc-200"
                                                checked={deductBags}
                                                onChange={e => setDeductBags(e.target.checked)}
                                            />
                                            {t.presetBoundDeduct}
                                            <span className="ml-auto font-display tabular-nums">
                                                {formatSilver(
                                                    roster.reduce(
                                                        (sum, p) =>
                                                            sum +
                                                            (p.role === "excluded" ? 0 : (amounts.get(p.id) ?? 0)),
                                                        0,
                                                    ),
                                                    language,
                                                )}
                                            </span>
                                        </label>
                                        <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                                            {deductBags ? t.presetBoundNote : t.boundNote}
                                        </p>
                                    </div>
                                )}
                                <div className="mt-4 grid grid-cols-2 items-start gap-5">
                                    <div className={field}>
                                        <span className="inline-flex items-center gap-1.5">
                                            <img
                                                src="/assets/icons/albion/icon_module_tax.png"
                                                alt=""
                                                width={16}
                                                height={16}
                                                draggable={false}
                                                className="size-4 shrink-0 object-contain"
                                            />
                                            {taxLabel}
                                        </span>
                                        <Amount language={language} label={taxLabel} value={tax} onChange={setTax} />
                                        {tax.kind === "percent" && (
                                            <div className="flex gap-2 text-xs">
                                                <input className="wl-input min-w-0 grow rounded p-2" maxLength={32}
                                                    value={presetName} onChange={event => setPresetName(event.target.value)}
                                                    placeholder={es ? "Nombre del preset" : "Preset name"} />
                                                <button type="button" disabled={!presetName.trim()} className="text-sapphire disabled:text-zinc-500"
                                                    onClick={() => changePreset(presetName, tax.bps)}>
                                                    {customPresets.some(row => row.name.toLowerCase() === presetName.trim().toLowerCase())
                                                        ? es ? "Actualizar" : "Update" : es ? "Guardar" : "Save"}
                                                </button>
                                            </div>
                                        )}
                                        {(worldBoss || studioActivity === "zvz") && (
                                            <p className="text-[11.5px] leading-snug font-normal text-zinc-400">
                                                {t.presetReserveHelp}
                                            </p>
                                        )}
                                    </div>
                                    <div className={field}>
                                        {es ? "Aplicar reparaciones" : "Apply repairs"}
                                        <div className="relative grid h-11 grid-cols-2 rounded-lg border border-white/[0.08] bg-white/[0.06] p-0.5">
                                            <span
                                                aria-hidden
                                                className="endurance-sunlight-active absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded-md motion-safe:transition-transform motion-safe:duration-[420ms] motion-safe:ease-[var(--wl-ease)]"
                                                style={{
                                                    transform: repairsOrder === "before_tax" ? "" : "translateX(100%)",
                                                }}
                                            />
                                            {(["before_tax", "after_tax"] as const).map(order => (
                                                <button
                                                    key={order}
                                                    type="button"
                                                    aria-pressed={repairsOrder === order}
                                                    onClick={() => setRepairsOrder(order)}
                                                    className="relative px-0.5 text-[11px] leading-normal hover:text-white aria-pressed:text-white 2xl:text-[12px]"
                                                >
                                                    {order === "before_tax"
                                                        ? es
                                                            ? "Antes del impuesto"
                                                            : "Before tax"
                                                        : es
                                                          ? "Después del impuesto"
                                                          : "After tax"}
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </section>
                        {!guildOnly && (
                            <section className="endurance-glass flex min-h-[320px] flex-1 flex-col rounded-2xl px-5 pb-2 2xl:px-6">
                                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 pt-3 2xl:pt-5">
                                    <h2 className="flex items-center gap-2 font-display text-lg font-semibold tracking-tight 2xl:text-xl">
                                        3. {t.splitPeople}
                                        <span className="text-sm text-zinc-400">{included}</span>
                                    </h2>
                                    <button
                                        type="button"
                                        className="endurance-press text-xs font-medium text-zinc-300 hover:text-white"
                                        onClick={() => setByCount(!byCount)}
                                    >
                                        {byCount ? t.rosterByName : t.rosterByCount}
                                    </button>
                                </div>
                                {newMembers.length > 0 ? (
                                    <button
                                        type="button"
                                        className="mt-2 self-start rounded-lg border border-white/20 px-3 py-2 text-xs text-zinc-100 hover:bg-white/10"
                                        onClick={() => setRoster([...roster, ...newMembers])}
                                    >
                                        {t.importActiveParty} ({activeParty.length})
                                    </button>
                                ) : (
                                    chest.officer &&
                                    !activeParty.length && (
                                        <p className="mt-1 text-xs text-zinc-400">{t.officerRosterHint}</p>
                                    )
                                )}
                                <div className="flex shrink-0 flex-wrap items-center gap-2 py-3">
                                    {preset.scouts && (
                                        <GlassSelect<SplitParticipantRole>
                                            label={t.presetAssignRole}
                                            value={addRole}
                                            className="min-h-11 w-auto min-w-28 text-[12px]"
                                            onChange={setAddRole}
                                            options={roles
                                                .filter(role => role !== "excluded")
                                                .map(role => ({
                                                    value: role,
                                                    label: roleLabel(role),
                                                }))}
                                        />
                                    )}
                                    {byCount ? (
                                        <input
                                            type="text"
                                            inputMode="numeric"
                                            value={slots}
                                            aria-label={t.unnamedSlots}
                                            placeholder={t.unnamedSlots}
                                            className="wl-input h-11 min-w-32 flex-1 rounded-lg px-3"
                                            onKeyDown={e => {
                                                if (e.key === "Enter") submitPlayers();
                                            }}
                                            onChange={e => {
                                                if (/^\d*$/.test(e.target.value)) setSlots(e.target.value);
                                            }}
                                        />
                                    ) : (
                                        <input
                                            value={draft}
                                            onChange={e => setDraft(e.target.value)}
                                            onKeyDown={e => {
                                                if (e.key === "Enter" && draft.trim()) addPlayers(draft);
                                            }}
                                            onPaste={e => {
                                                const names = e.clipboardData.getData("text");
                                                if (names.trim()) {
                                                    e.preventDefault();
                                                    addPlayers(names);
                                                }
                                            }}
                                            className="wl-input h-11 min-w-32 flex-1 rounded-lg px-3"
                                            aria-label={t.presetAddNames}
                                            placeholder={t.presetList}
                                        />
                                    )}
                                    <button
                                        type="button"
                                        className="wl-btn-secondary flex h-11 items-center gap-1 rounded-lg px-3 text-[12px]"
                                        disabled={byCount ? !validCount : !draft.trim()}
                                        aria-label={byCount ? t.addUnnamed : t.presetAddNames}
                                        onClick={submitPlayers}
                                    >
                                        <Plus size={14} />
                                        {addLabel}
                                    </button>
                                </div>
                                {advanced && hasFines && (
                                    <div className="mb-3 flex items-center gap-2.5 text-xs text-zinc-300">
                                        <span>{es ? "Destino de las multas" : "Fine destination"}</span>
                                        <GlassSelect<FineDestinationMode>
                                            label={es ? "Destino de las multas" : "Fine destination"}
                                            value={fineDestination}
                                            onChange={setFineDestination}
                                            className="min-h-8 w-auto min-w-[208px] py-1 text-xs"
                                            options={[
                                                {
                                                    value: "redistribute",
                                                    label: es
                                                        ? "Redistribuir entre jugadores"
                                                        : "Redistribute to players",
                                                },
                                                {
                                                    value: "guild_bank",
                                                    label: es ? "Banco del gremio" : "Guild bank",
                                                },
                                            ]}
                                        />
                                    </div>
                                )}
                                <div className="@container min-h-0 flex-1 overflow-auto scroll-pt-11 motion-safe:scroll-smooth [scrollbar-gutter:stable]">
                                    <div
                                        className={
                                            grid +
                                            " sticky top-0 z-10 rounded-md border-b border-white/[0.10] bg-[rgba(15,20,32,0.84)] py-2.5 text-xs font-medium text-zinc-200"
                                        }
                                    >
                                        <span className="pl-2">{es ? "Jugador" : "Player"}</span>
                                        <span className="pl-2">{es ? "Rol" : "Role"}</span>
                                        {advanced && <span>{es ? "Multa" : "Fine"}</span>}
                                    </div>
                                    {roster.length === 0 && (
                                        <div className="flex h-[80%] flex-col items-center justify-center gap-3.5 text-[13.5px] text-zinc-300">
                                            <p className="max-w-sm text-center leading-relaxed">
                                                {byCount ? t.presetAddCount : t.presetPasteHint}
                                            </p>
                                        </div>
                                    )}
                                    <ul className="divide-y divide-white/[0.06]">
                                        {displayRoster.map(({ player: p, index, missing }) => {
                                            const payout = data?.participants?.[index];
                                            const legacyScout = cta && p.role === "scout";
                                            const RoleIcon = roleIcons[p.role];
                                            return (
                                                <li
                                                    key={p.id}
                                                    className="wl-defer [contain-intrinsic-block-size:auto_64px] hover:bg-white/[0.045]"
                                                >
                                                    <div className={grid + " min-h-16"}>
                                                        <span
                                                            className="flex min-w-0 items-center gap-2.5 pl-2 text-[15px] font-semibold"
                                                            title={p.name}
                                                        >
                                                            <button
                                                                type="button"
                                                                disabled={!payout || busy}
                                                                title={
                                                                    payout
                                                                        ? [
                                                                              t.copyTransfer,
                                                                              formatSilver(
                                                                                  payout.finalPayout,
                                                                                  language,
                                                                              ),
                                                                              formatParticipantAdjustment(
                                                                                  payout,
                                                                                  language,
                                                                              ),
                                                                          ]
                                                                              .filter(part => part !== "—")
                                                                              .join(" · ")
                                                                        : roleLabel(p.role)
                                                                }
                                                                aria-label={
                                                                    t.copyTransfer +
                                                                    " · " +
                                                                    p.name +
                                                                    (payout
                                                                        ? " · " +
                                                                          formatSilver(payout.finalPayout, language)
                                                                        : "")
                                                                }
                                                                onClick={() =>
                                                                    payout && void copyPayout(index, payout.finalPayout)
                                                                }
                                                                className="group grid size-8 shrink-0 place-items-center rounded-full bg-white/[0.06] text-zinc-200"
                                                            >
                                                                {copiedRow === index ? (
                                                                    <Check size={16} />
                                                                ) : (
                                                                    <>
                                                                        <RoleIcon
                                                                            size={17}
                                                                            className="group-enabled:group-hover:hidden group-focus-visible:hidden"
                                                                        />
                                                                        <Copy
                                                                            size={14}
                                                                            className="hidden group-enabled:group-hover:block group-focus-visible:block"
                                                                        />
                                                                    </>
                                                                )}
                                                            </button>
                                                            <span className="flex min-w-0 items-center gap-2">
                                                                <span className="truncate">{p.name}</span>
                                                                {missing && (
                                                                    <span className="shrink-0 text-xs font-semibold text-crimson">
                                                                        {t.missingLoot}
                                                                    </span>
                                                                )}
                                                            </span>
                                                        </span>
                                                        <div className={legacyScout ? "" : "@[650px]:hidden"}>
                                                            <GlassSelect<SplitParticipantRole>
                                                                label={(es ? "Rol de " : "Role of ") + p.name}
                                                                value={p.role}
                                                                onChange={role => update(p.id, { role })}
                                                                className="min-h-9 py-1 text-[13px]"
                                                                options={(legacyScout ? roles : availableRoles).map(
                                                                    role => ({
                                                                        value: role,
                                                                        label: roleLabel(role),
                                                                    }),
                                                                )}
                                                            />
                                                        </div>
                                                        <div
                                                            hidden={legacyScout}
                                                            role="group"
                                                            aria-label={p.name}
                                                            className="hidden items-center gap-0.5 rounded-lg bg-white/[0.06] p-1 @[650px]:flex"
                                                        >
                                                            {availableRoles.map(role => (
                                                                <button
                                                                    key={role}
                                                                    type="button"
                                                                    aria-pressed={p.role === role}
                                                                    onClick={() => update(p.id, { role })}
                                                                    className="grow rounded-md border border-transparent px-1 py-2 text-[11.5px] font-medium text-zinc-400 hover:bg-white/[0.07] hover:text-white 2xl:text-[12px]"
                                                                >
                                                                    {roleLabel(role)}
                                                                </button>
                                                            ))}
                                                        </div>
                                                        {advanced &&
                                                            (p.role === "excluded" ? (
                                                                <span className="pl-2 text-zinc-400">—</span>
                                                            ) : (
                                                                <Fine
                                                                    player={p}
                                                                    language={language}
                                                                    onChange={patch => update(p.id, patch)}
                                                                />
                                                            ))}
                                                        <button
                                                            type="button"
                                                            aria-label={(es ? "Quitar " : "Remove ") + p.name}
                                                            className="rounded-md p-1 text-zinc-400 hover:text-zinc-100"
                                                            onClick={() =>
                                                                setRoster(roster.filter(row => row.id !== p.id))
                                                            }
                                                        >
                                                            <Trash2 size={14} />
                                                        </button>
                                                    </div>
                                                    {p.role !== "excluded" && p.role !== "scout" && (
                                                        <label className="flex items-center gap-2 px-2 pb-2 text-xs text-zinc-300">
                                                            {es ? "Peso relativo" : "Relative weight"}
                                                            <span className="w-20 rounded border border-white/15">
                                                                <Percentage max={999.99} label={(es ? "Peso de " : "Weight of ") + p.name}
                                                                    value={(p.weightBps ?? 10000) / 100}
                                                                    onChange={value => update(p.id, { weightBps: Math.round(value * 100) })} />
                                                            </span>%
                                                        </label>
                                                    )}
                                                    {advanced && p.role !== "excluded" && deductBags && (
                                                        <label className="flex items-center justify-between gap-2 px-2 pb-3 text-xs text-zinc-300">
                                                            {t.boundPerPlayer}
                                                            <SilverInput
                                                                language={language}
                                                                ariaLabel={t.boundPerPlayer + " · " + p.name}
                                                                className="wl-input h-8 w-40 rounded-md px-2 text-right tabular-nums"
                                                                value={amounts.get(p.id) ?? 0}
                                                                onChange={value =>
                                                                    setManualBags(old => ({ ...old, [p.id]: value }))
                                                                }
                                                            />
                                                        </label>
                                                    )}
                                                    {advanced && p.role !== "excluded" && p.penaltyValue > 0 && (
                                                        <input
                                                            className="wl-input my-2 h-11 w-full rounded-md px-3"
                                                            aria-label={(es ? "Motivo · " : "Reason · ") + p.name}
                                                            placeholder={es ? "Motivo opcional" : "Optional reason"}
                                                            value={p.penaltyReason}
                                                            onChange={e =>
                                                                update(p.id, { penaltyReason: e.target.value })
                                                            }
                                                        />
                                                    )}
                                                </li>
                                            );
                                        })}
                                    </ul>
                                </div>
                            </section>
                        )}
                    </fieldset>
                    <aside className="endurance-glass flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl">
                        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.08] px-5 py-3 2xl:px-7">
                            <div className="flex items-center gap-2 text-[13.5px] font-semibold text-zinc-100">
                                <ReceiptText size={16} className="text-zinc-300" />
                                <span>
                                    {guildOnly ? "3." : "4."} {t.splitProof}
                                </span>
                            </div>
                            <button
                                type="button"
                                onMouseEnter={() => preloadBannerGallery()}
                                onFocus={() => preloadBannerGallery()}
                                onClick={() => {
                                    preloadBannerGallery();
                                    setReceiptBgModalOpen(true);
                                }}
                                className="bg-white/[0.06] endurance-sunlight-hover endurance-press relative inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-zinc-200 hover:text-white"
                            >
                                <ImageIcon className="h-3.5 w-3.5 text-zinc-300" />
                                <span>{es ? "Editar fondo" : "Edit background"}</span>
                            </button>
                        </div>
                        <div
                            className="flex min-h-0 flex-1 flex-col justify-center-safe overflow-y-auto p-4 2xl:p-5"
                            aria-busy={!current && canCalculate}
                        >
                            {previewWithBg || (canCalculate && !current) ? (
                                <SplitSummaryCard data={previewWithBg} language={language} />
                            ) : (
                                <div
                                    role="status"
                                    className="my-auto flex shrink-0 flex-col items-center justify-center gap-3.5 px-6 py-3 text-center text-[13.5px] text-zinc-300"
                                >
                                    <span className="grid size-14 place-items-center rounded-2xl border border-white/[0.12] bg-white/[0.05] text-zinc-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]">
                                        <ReceiptText size={26} strokeWidth={1.5} />
                                    </span>
                                    <h2 className="font-display text-[21px] font-semibold text-white">
                                        {es ? "Comprobante de reparto" : "Loot split receipt"}
                                    </h2>
                                    <p className="max-w-xs leading-relaxed text-zinc-300">
                                        {!canCalculate
                                            ? es
                                                ? "Añade al menos un jugador con derecho a pago."
                                                : "Include at least one player."
                                            : (current && response?.error) || (es ? "Calculando…" : "Calculating…")}
                                    </p>
                                </div>
                            )}
                        </div>
                        {sample && <p className="px-4 pb-4 text-center text-xs text-zinc-200">{t.localSample}</p>}
                        <div className="shrink-0 border-t border-white/[0.08] p-4 2xl:p-6">
                            <div className="flex gap-2">
                                {(["discord", "png"] as const).map(kind => {
                                    const png = kind === "png";
                                    const done = exported === kind;
                                    const Icon = png ? Download : Copy;
                                    const label = png
                                        ? t.downloadReceipt
                                        : es
                                          ? "Copiar resumen (Discord)"
                                          : "Copy Discord summary";
                                    const confirmation = png ? t.auditSaved : es ? "Resumen copiado" : "Summary copied";
                                    return (
                                        <button
                                            key={kind}
                                            type="button"
                                            aria-live="polite"
                                            disabled={!valid || busy || done}
                                            onClick={() => void exportReceipt(kind)}
                                            className={
                                                "flex min-h-10 flex-1 items-center justify-center rounded-lg px-2 py-1 text-xs font-semibold 2xl:text-[13px] " +
                                                (done
                                                    ? "border border-emerald-400/35 bg-emerald-500/16 text-emerald-100"
                                                    : png
                                                      ? "relative endurance-press endurance-sunlight-active border border-white/[0.22] bg-white/[0.12] text-white disabled:opacity-45"
                                                      : "wl-btn-secondary")
                                            }
                                        >
                                            <span
                                                key={String(done)}
                                                className="wl-animate-fade flex items-center justify-center gap-1.5"
                                            >
                                                {done ? (
                                                    <>
                                                        {confirmation}
                                                        <Check
                                                            size={16}
                                                            className="endurance-swap shrink-0 text-zinc-100"
                                                        />
                                                    </>
                                                ) : (
                                                    <>
                                                        <Icon size={15} className="shrink-0" />
                                                        {png && exporting === kind ? t.auditGenerating : label}
                                                    </>
                                                )}
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    </aside>
                </div>
            </div>
            <ReceiptBannerEditorModal
                open={receiptBgModalOpen}
                language={language}
                activity={studioActivity}
                data={previewWithBg}
                value={receiptBg}
                onSave={next => {
                    if (!sample && !saveReceiptBackground(next)) throw new Error("storage");
                    setReceiptBg(next);
                    if (!sample) setNotice(es ? "Fondo del comprobante guardado." : "Receipt background saved.");
                }}
                onClose={() => setReceiptBgModalOpen(false)}
            />
        </dialog>
    );
}
