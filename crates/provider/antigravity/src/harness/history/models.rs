//! Canonical model enum names extracted from the fingerprint-verified installed descriptor.

use std::collections::BTreeMap;

use super::wire::{Field, Message};
use super::{Error, Result};

#[derive(Debug)]
pub(super) struct Models(BTreeMap<u64, String>);

impl Models {
    pub(super) fn parse(descriptor: &[u8]) -> Result<Self> {
        let mut models = BTreeMap::new();
        for field in Message(descriptor).fields() {
            let (5, Field::Bytes(definition)) = field? else {
                continue;
            };
            let definition = Message(definition);
            if definition.text(1, 128)?.as_deref() != Some("Model") {
                continue;
            }
            for field in definition.fields() {
                let (2, Field::Bytes(value)) = field? else {
                    continue;
                };
                let value = Message(value);
                let name = value.text(1, 128)?.ok_or(Error::Failed)?;
                let number = value.integer(2)?.unwrap_or(0);
                if !name.starts_with("MODEL_")
                    || !name.bytes().all(|byte| {
                        byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'_'
                    })
                    || number > i32::MAX.cast_unsigned().into()
                    || models.len() >= 8192
                {
                    return Err(Error::Failed);
                }
                // Protobuf JSON uses the first declared name when an enum allows aliases.
                models.entry(number).or_insert(name);
            }
        }
        if models.len() < 2 || models.get(&0).map(String::as_str) != Some("MODEL_UNSPECIFIED") {
            return Err(Error::Unavailable);
        }
        Ok(Self(models))
    }

    pub(super) fn get(&self, number: Option<u64>) -> Result<Option<&str>> {
        match number {
            Some(0) | None => Ok(None),
            Some(number) => self
                .0
                .get(&number)
                .map(|name| Some(name.as_str()))
                .ok_or(Error::Failed),
        }
    }
}
