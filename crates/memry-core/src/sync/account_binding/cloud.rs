//! Mobile registers before it knows whether the account has a free slot.
//! A reservation is not a server binding: older builds see a Local opt-out,
//! and a crash leaves only a retry of this account and local ID available.
use super::*;
use crate::api::errors::ApiError;

pub(super) const REGISTERING: &str = "sync.cloud-registering.v1";

#[derive(PartialEq)]
enum Attempt {
    First,
    Retry,
    Bound,
}

// The shells check for an empty, discardable folder before every registration,
// including a restart in the middle of a request. The reservation is pending work.
pub(crate) fn pending(db: &Db, session: &AuthSession, id: &str) -> Result<bool, SyncError> {
    let target = Target::for_adoption(db, session, id)?;
    let Target::Cloud {
        owner: Some(user), ..
    } = &target
    else {
        return Ok(false);
    };
    Ok(db.call_blocking(|conn| {
        let tx = nested_tx::begin(conn).map_err(failed)?;
        if read_meta(&tx, REGISTERING)?.is_none() {
            return Ok(false);
        }
        // Validate the original folder without consuming the reservation.
        take_reservation(&tx, user, id)?;
        Ok(decide(&tx, &target, id, db)? == VaultEligibility::LegacyCloud)
    })?)
}

pub(crate) async fn register(
    db: &Db,
    session: &AuthSession,
    id: &str,
    name: String,
) -> Result<(), SyncError> {
    let target = Target::for_adoption(db, session, id)?;
    let Target::Cloud {
        owner: Some(user), ..
    } = &target
    else {
        return Err(refused("Sign in to Cloud first.").into());
    };
    if id.len() > 128 || segment(id).is_err() {
        return Err(refused("Invalid server vault ID.").into());
    }

    let attempt = db.call_blocking(|conn| {
        let tx = nested_tx::begin(conn).map_err(failed)?;
        let retry = read_meta(&tx, REGISTERING)?.is_some();
        if retry {
            take_reservation(&tx, user, id)?;
        }
        if decide(&tx, &target, id, db)? != VaultEligibility::LegacyCloud {
            return Err(refused("This folder cannot join the Cloud account."));
        }
        if stored(&tx)?.is_some() {
            // The shell may have died after success but before marking itself attached.
            if server_vault::bound(&tx)?.as_deref() == Some(id) {
                return Ok(Attempt::Bound);
            }
            return Err(refused("This vault already belongs to Cloud."));
        }
        save_cloud_choice(&tx, user, BindingMode::Local)?;
        write_meta(&tx, REGISTERING, id)?;
        tx.commit().map_err(failed)?;
        Ok(if retry {
            Attempt::Retry
        } else {
            Attempt::First
        })
    })?;

    let result = session.register_vault(id.to_owned(), name).await;
    match &result {
        Ok(()) if attempt == Attempt::Bound => return Ok(()),
        Ok(()) => (),
        Err(ApiError::PaymentRequired {
            code: Some(code), ..
        }) if code == "SYNC_VAULT_LIMIT_EXCEEDED" => {
            if attempt != Attempt::First {
                return Err(refused(
                    "An earlier Cloud registration is unresolved. Retry with the same vault.",
                )
                .into());
            }
        }
        Err(_) => return result.map_err(Into::into),
    }
    db.call_blocking(|conn| {
        let tx = nested_tx::begin(conn).map_err(failed)?;
        take_reservation(&tx, user, id)?;
        if decide(&tx, &target, id, db)? != VaultEligibility::LegacyCloud {
            return Err(refused("The vault changed during Cloud registration."));
        }
        if result.is_ok() {
            tx.execute("DELETE FROM meta WHERE key=?1", [LOCAL])
                .map_err(failed)?;
            bind_cloud(&tx, id, user)?;
        }
        tx.commit().map_err(failed)
    })?;
    result.map_err(Into::into)
}

fn take_reservation(conn: &Connection, user: &str, id: &str) -> Result<(), StorageError> {
    if read_meta(conn, REGISTERING)?.as_deref() != Some(id)
        || !stored(conn)?.is_some_and(|b| b.user_id == user && b.mode == BindingMode::Local)
        || server_vault::bound(conn)?.is_some()
    {
        return Err(refused(
            "The Cloud registration belongs to another account or vault.",
        ));
    }
    conn.execute(
        "DELETE FROM meta WHERE key IN (?1, ?2)",
        [REGISTERING, META_ACCOUNT_BINDING],
    )
    .map_err(failed)?;
    Ok(())
}
