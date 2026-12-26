use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    #[default]
    Es,
    En,
}

impl Language {
    pub fn from_code(code: &str) -> Self {
        match code.trim().to_ascii_lowercase().as_str() {
            "en" | "en-us" | "en-gb" | "english" => Self::En,
            _ => Self::Es,
        }
    }

    pub fn code(self) -> &'static str {
        match self {
            Self::Es => "es",
            Self::En => "en",
        }
    }
}

pub fn format_silver(amount: i64, lang: Language) -> String {
    let negative = amount < 0;
    let digits = amount.unsigned_abs().to_string();
    let sep = match lang {
        Language::Es => '.',
        Language::En => ',',
    };
    let mut out = String::with_capacity(digits.len() + digits.len() / 3 + 1);
    if negative {
        out.push('-');
    }
    let len = digits.len();
    for (idx, ch) in digits.chars().enumerate() {
        if idx > 0 && (len - idx).is_multiple_of(3) {
            out.push(sep);
        }
        out.push(ch);
    }
    out
}

pub fn status_label(status: &str, lang: Language) -> &'static str {
    match (status, lang) {
        ("deposited", Language::Es) => "Depositado",
        ("deposited", Language::En) => "Deposited",
        ("lost_on_death", Language::Es) => "Perdido al morir",
        ("lost_on_death", Language::En) => "Lost on death",
        ("resolved", Language::Es) => "Resuelto",
        ("resolved", Language::En) => "Resolved",
        ("missing", Language::Es) => "Faltante",
        ("missing", Language::En) => "Missing",
        ("pending", Language::Es) => "Pendiente",
        ("pending", Language::En) => "Pending",
        ("approved", Language::Es) => "Aprobado",
        ("approved", Language::En) => "Approved",
        ("rejected", Language::Es) => "Rechazado",
        ("rejected", Language::En) => "Rejected",
        ("paid", Language::Es) => "Pagado",
        ("paid", Language::En) => "Paid",
        _ => "N/A",
    }
}
