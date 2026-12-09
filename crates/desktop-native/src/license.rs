//! Licence identifiers, mirroring `normalizeLicense` in `@cesta/domain`.
//!
//! Stored licences are identifiers. Display spellings earlier versions wrote are read as the
//! identifier and written back as one on the next save of that record; custom values are kept.

use serde_json::Value;

/// Preset licence identifiers (`LICENSE_IDS` in `@cesta/domain`).
pub const LICENSE_IDS: [&str; 5] = [
    "CC-BY-4.0",
    "CC-BY-NC-4.0",
    "CC-BY-SA-4.0",
    "CC0-1.0",
    "all-rights-reserved",
];

/// The licence a new record gets when none is given.
pub const DEFAULT_LICENSE: &str = "all-rights-reserved";

const LEGACY_SPELLINGS: [(&str, &str); 5] = [
    ("all rights reserved", "all-rights-reserved"),
    ("cc by 4.0", "CC-BY-4.0"),
    ("cc by-nc 4.0", "CC-BY-NC-4.0"),
    ("cc by-sa 4.0", "CC-BY-SA-4.0"),
    ("cc0 1.0", "CC0-1.0"),
];

/// Maps a known licence, in any spelling Cesta has stored, to its identifier; returns other
/// values trimmed and otherwise unchanged.
#[must_use]
pub fn normalize_license(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.is_empty() || LICENSE_IDS.contains(&trimmed) {
        return trimmed.to_owned();
    }
    let lower = trimmed.to_lowercase();
    LICENSE_IDS
        .iter()
        .find(|id| id.to_lowercase() == lower)
        .or_else(|| {
            LEGACY_SPELLINGS
                .iter()
                .find(|(spelling, _)| *spelling == lower)
                .map(|(_, id)| id)
        })
        .map_or_else(|| trimmed.to_owned(), |id| (*id).to_owned())
}

/// Normalises `license` inside a rights object in place. With `default_when_empty`, a missing or
/// blank licence becomes [`DEFAULT_LICENSE`] (new records); otherwise it is left as it is.
pub fn normalize_rights_license(rights: &mut Value, default_when_empty: bool) {
    let Some(object) = rights.as_object_mut() else {
        return;
    };
    let normalized = object
        .get("license")
        .and_then(Value::as_str)
        .map_or_else(String::new, normalize_license);
    if !normalized.is_empty() {
        object.insert("license".into(), Value::String(normalized));
    } else if default_when_empty {
        object.insert("license".into(), Value::String(DEFAULT_LICENSE.into()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn known_spellings_become_identifiers() {
        assert_eq!(
            normalize_license("All rights reserved"),
            "all-rights-reserved"
        );
        assert_eq!(normalize_license("  CC BY-NC 4.0 "), "CC-BY-NC-4.0");
        assert_eq!(normalize_license("cc-by-sa-4.0"), "CC-BY-SA-4.0");
        assert_eq!(normalize_license("CC0 1.0"), "CC0-1.0");
        assert_eq!(normalize_license("CC-BY-4.0"), "CC-BY-4.0");
    }

    #[test]
    fn custom_licences_are_kept() {
        assert_eq!(
            normalize_license(" Licencia comunitaria del territorio "),
            "Licencia comunitaria del territorio"
        );
        assert_eq!(normalize_license(""), "");
    }

    #[test]
    fn rights_objects_are_normalised_in_place() {
        let mut rights = json!({ "license": "All rights reserved", "publication_allowed": false });
        normalize_rights_license(&mut rights, false);
        assert_eq!(rights["license"], "all-rights-reserved");
        assert_eq!(rights["publication_allowed"], false);

        let mut blank = json!({ "license": "  " });
        normalize_rights_license(&mut blank, false);
        assert_eq!(blank["license"], "  ");
        normalize_rights_license(&mut blank, true);
        assert_eq!(blank["license"], DEFAULT_LICENSE);

        let mut missing = json!({});
        normalize_rights_license(&mut missing, true);
        assert_eq!(missing["license"], DEFAULT_LICENSE);
    }
}
