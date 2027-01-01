use std::collections::HashMap;
use std::sync::LazyLock;

use serde::{Deserialize, Serialize};

static WORLD_TYPES: LazyLock<HashMap<&str, &str>> = LazyLock::new(|| {
    include_str!("../../assets/world-zone-types.tsv")
        .lines()
        .filter_map(|line| line.split_once('\t'))
        .collect()
});

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ContentType {
    Hellgate,
    RandomDungeon,
    CorruptedDungeon,
    Island,
    Hideout,
    Expedition,
    Arena,
    KnightfallAbbey,
    Mists,
    AbyssalDepths,
    AncientLands,
    AvalonTunnel,
    StaticDungeon,
    OpenWorld,
}

impl ContentType {
    pub fn label(self) -> Option<&'static str> {
        Some(match self {
            Self::Hellgate => "Hellgate",
            Self::RandomDungeon | Self::StaticDungeon => "Mazmorra",
            Self::CorruptedDungeon => "Mazmorra corrupta",
            Self::Island => "Isla",
            Self::Hideout => "Escondite",
            Self::Expedition => "Expedición",
            Self::Arena => "Arena",
            Self::KnightfallAbbey => "Abadía de Knightfall",
            Self::Mists => "Nieblas",
            Self::AbyssalDepths => "Profundidades abisales",
            Self::AncientLands => "Tierras antiguas",
            Self::AvalonTunnel => "Caminos de Avalon",
            Self::OpenWorld => return None,
        })
    }

    pub fn is_dungeon(self) -> bool {
        matches!(
            self,
            Self::RandomDungeon
                | Self::CorruptedDungeon
                | Self::Hellgate
                | Self::KnightfallAbbey
                | Self::AbyssalDepths
                | Self::StaticDungeon
        )
    }
}

fn is_static(map_type: &str) -> bool {
    matches!(
        map_type,
        "DUNGEON_SAFEAREA" | "DUNGEON_YELLOW" | "DUNGEON_RED"
    ) || matches!(
        map_type.strip_prefix("DUNGEON_BLACK_"),
        Some("1" | "2" | "3" | "4" | "5" | "6")
    )
}

pub(super) fn classify(
    id: Option<&str>,
    reported_types: &[Option<&str>],
    parents: [Option<&str>; 2],
) -> (Option<ContentType>, Option<String>) {
    use ContentType::*;
    let id = id.unwrap_or_default().to_ascii_uppercase();
    let mut descriptors = vec![id.clone()];
    descriptors.extend(
        reported_types
            .iter()
            .flatten()
            .map(|s| s.to_ascii_uppercase()),
    );
    let ordered = [
        ("HELLCLUSTER", Hellgate),
        ("RANDOMDUNGEON", RandomDungeon),
        ("CORRUPTEDDUNGEON", CorruptedDungeon),
        ("ISLAND", Island),
        ("HIDEOUT", Hideout),
        ("EXPEDITION", Expedition),
        ("ARENA", Arena),
        ("MISTSDUNGEON", KnightfallAbbey),
        ("MISTS", Mists),
        ("HELLDUNGEON", AbyssalDepths),
        ("DRAGONAREA", AncientLands),
    ];
    let instance_tokens = descriptors.iter().flat_map(|value| value.split('@'));
    let mut content = ordered.into_iter().find_map(|(token, kind)| {
        instance_tokens
            .clone()
            .any(|value| !value.starts_with("TUNNEL_") && value.contains(token))
            .then_some(kind)
    });
    if let Some(&map_type) = id.split('@').find_map(|token| WORLD_TYPES.get(token)) {
        descriptors.push(map_type.to_owned());
    }
    let parent_types = parents.map(|parent| {
        parent.map(|id| {
            let id = id.to_ascii_uppercase();
            WORLD_TYPES
                .get(id.as_str())
                .map_or(id.as_str(), |map_type| map_type)
                .to_owned()
        })
    });
    let own_types = descriptors
        .iter()
        .flat_map(|value| value.split('@').filter(|s| !s.is_empty()));
    let modes = own_types.chain(parent_types.iter().flatten().map(String::as_str));
    let static_zone = !id.starts_with("DNG-MISTS-") && modes.clone().any(is_static);
    if content.is_none() {
        content = if modes.clone().any(|mode| mode.starts_with("TUNNEL_")) {
            Some(AvalonTunnel)
        } else if static_zone {
            Some(StaticDungeon)
        } else if modes.clone().any(|mode| {
            mode.split('_').any(|token| {
                matches!(
                    token,
                    "SAFE"
                        | "SAFEAREA"
                        | "PLAYERCITY"
                        | "OPENWORLD"
                        | "YELLOW"
                        | "RED"
                        | "BLACK"
                        | "BLUEZONE"
                        | "YELLOWZONE"
                        | "REDZONE"
                        | "BLACKZONE"
                )
            })
        }) {
            Some(OpenWorld)
        } else {
            None
        };
    }
    let [first, second] = parents;
    let parent = if content == Some(StaticDungeon) {
        second.or(first)
    } else {
        first.or(second)
    };
    (content, parent.map(str::to_owned))
}
