use super::*;

#[test]
fn identities_reject_invalid_values() {
    let bot = BotId::generate();
    assert_eq!(bot.to_string().parse(), Ok(bot));
    for invalid in ["", "not-an-id", "00000000-0000-0000-0000-000000000000"] {
        assert!(invalid.parse::<BotId>().is_err());
    }
}
