use super::{Route, route};

#[test]
fn routes_every_listed_method_to_its_owning_service() {
    let services = [
        (crate::git::rpc::METHODS, Route::Checkout),
        (crate::forge::rpc::METHODS, Route::Forge),
        (crate::files::connection::METHODS, Route::Files),
    ];
    for (methods, expected) in services {
        for method in methods {
            assert_eq!(route(method.name), Some(expected), "{}", method.name);
        }
    }
}

#[test]
fn declines_foreign_prefixes_and_non_request_names() {
    assert_eq!(route("workspace.list.request"), None);
    assert_eq!(route("checkout.diff.update"), None);
}
