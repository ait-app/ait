//! Bounded protobuf wire reads; unknown fields are skipped without decoding their contents.

use super::{Error, Result};

#[derive(Clone, Copy)]
pub(in crate::harness) enum Field<'a> {
    Integer(u64),
    Bytes(&'a [u8]),
    Fixed,
}

#[derive(Clone, Copy)]
pub(in crate::harness) struct Message<'a>(pub(in crate::harness) &'a [u8]);

impl<'a> Message<'a> {
    pub(in crate::harness) fn fields(self) -> Fields<'a> {
        Fields(self.0)
    }

    fn field(self, number: u32) -> Result<Option<Field<'a>>> {
        let mut found = None;
        for field in self.fields() {
            let (tag, value) = field?;
            if tag == number && found.replace(value).is_some() {
                return Err(Error::Failed);
            }
        }
        Ok(found)
    }

    pub(in crate::harness) fn integer(self, number: u32) -> Result<Option<u64>> {
        match self.field(number)? {
            Some(Field::Integer(value)) => Ok(Some(value)),
            None => Ok(None),
            Some(Field::Bytes(_) | Field::Fixed) => Err(Error::Failed),
        }
    }

    pub(in crate::harness) fn bytes(self, number: u32) -> Result<Option<&'a [u8]>> {
        match self.field(number)? {
            Some(Field::Bytes(value)) => Ok(Some(value)),
            None => Ok(None),
            Some(Field::Integer(_) | Field::Fixed) => Err(Error::Failed),
        }
    }

    pub(in crate::harness) fn message(self, number: u32) -> Result<Message<'a>> {
        Ok(Message(self.bytes(number)?.unwrap_or_default()))
    }

    pub(in crate::harness) fn text(self, number: u32, limit: usize) -> Result<Option<String>> {
        let Some(bytes) = self.bytes(number)? else {
            return Ok(None);
        };
        if bytes.len() > limit {
            return Err(Error::Failed);
        }
        let value = std::str::from_utf8(bytes).map_err(|_| Error::Failed)?;
        if value.chars().any(char::is_control) {
            return Err(Error::Failed);
        }
        Ok((!value.is_empty()).then(|| value.to_owned()))
    }

    pub(in crate::harness) fn indices(self, number: u32) -> Result<Vec<u64>> {
        let mut result = Vec::new();
        for field in self.fields() {
            let (tag, value) = field?;
            if tag != number {
                continue;
            }
            match value {
                Field::Integer(value) => push_index(&mut result, value)?,
                Field::Bytes(mut bytes) => {
                    while !bytes.is_empty() {
                        push_index(&mut result, varint(&mut bytes)?)?;
                    }
                }
                Field::Fixed => return Err(Error::Failed),
            }
        }
        Ok(result)
    }
}

fn push_index(indices: &mut Vec<u64>, value: u64) -> Result<()> {
    if indices.len() == super::MAX_ROWS || value >= super::MAX_ROWS as u64 {
        return Err(Error::Failed);
    }
    indices.push(value);
    Ok(())
}

pub(in crate::harness) struct Fields<'a>(&'a [u8]);

impl Fields<'_> {
    /// Bytes not yet consumed, so a caller can tell where the last field ended.
    pub(in crate::harness) fn remaining(&self) -> usize {
        self.0.len()
    }
}

impl<'a> Iterator for Fields<'a> {
    type Item = Result<(u32, Field<'a>)>;

    fn next(&mut self) -> Option<Self::Item> {
        if self.0.is_empty() {
            return None;
        }
        let parsed = field(&mut self.0);
        if parsed.is_err() {
            self.0 = &[];
        }
        Some(parsed)
    }
}

fn field<'a>(bytes: &mut &'a [u8]) -> Result<(u32, Field<'a>)> {
    let tag = varint(bytes)?;
    let number = u32::try_from(tag >> 3).map_err(|_| Error::Failed)?;
    if number == 0 || number > 0x1fff_ffff {
        return Err(Error::Failed);
    }
    let value = match tag & 7 {
        0 => Field::Integer(varint(bytes)?),
        1 => {
            take(bytes, 8)?;
            Field::Fixed
        }
        2 => {
            let length = usize::try_from(varint(bytes)?).map_err(|_| Error::Failed)?;
            Field::Bytes(take(bytes, length)?)
        }
        5 => {
            take(bytes, 4)?;
            Field::Fixed
        }
        _ => return Err(Error::Failed),
    };
    Ok((number, value))
}

fn take<'a>(bytes: &mut &'a [u8], length: usize) -> Result<&'a [u8]> {
    let (value, remaining) = bytes.split_at_checked(length).ok_or(Error::Failed)?;
    *bytes = remaining;
    Ok(value)
}

fn varint(bytes: &mut &[u8]) -> Result<u64> {
    let mut value = 0_u64;
    for shift in (0..70).step_by(7) {
        let byte = *take(bytes, 1)?.first().ok_or(Error::Failed)?;
        if shift == 63 && byte > 1 {
            return Err(Error::Failed);
        }
        value |= u64::from(byte & 0x7f) << shift;
        if byte < 0x80 {
            return Ok(value);
        }
    }
    Err(Error::Failed)
}
