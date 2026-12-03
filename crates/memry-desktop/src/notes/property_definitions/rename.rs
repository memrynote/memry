//! A definition renamed with the vault-wide field rename (`renameDefinition` of
//! `tags/schema/field-rename.ts`), and an option renamed (`notes:rename-property-option`), whose
//! notes follow it (`notes::option_rename`).

use memry_core::domain::property_admin::option_renames::OptionRenameJob;

use super::{DefinitionsError, Next, PropertyDefinitions, each_list, named};

impl PropertyDefinitions {
    /// `to` takes `from`'s definition unless it has one of its own (a file entry or a record this
    /// build cannot read counts), then `from`'s goes; each step is an edit of its own turn, so
    /// the file and the records keep one writer. A name with no definition this build reads
    /// leaves both alone. `true` when `from`'s definition went. Run again after a stop between
    /// the steps, it finishes what is left.
    pub fn rename(&self, from: &str, to: &str) -> Result<bool, DefinitionsError> {
        let Some(definition) = self.change(from, |current| Ok((Next::Keep, current)))? else {
            return Ok(false);
        };
        self.change_renaming(to, None, |existing, held| {
            let next = match existing.is_some() || held.defined_elsewhere() {
                true => Next::Keep,
                false => Next::Put(definition.clone()),
            };
            Ok((next, ()))
        })?;
        self.change(from, |_| Ok((Next::Remove, ())))?;
        Ok(true)
    }

    /// `notes:rename-property-option`. Electron renamed the option in the definition only, so
    /// every note holding it stopped matching it (`vault/property-definitions.ts:309-314`,
    /// `:646-669`). Here the notes follow (#3517, Kaan, 2 Dec): the job is queued before the
    /// definition is written, so a stop between the two still rewrites them, and
    /// `notes::option_rename` runs it. `Some` when the definition held `old`; one that did
    /// not, or an edit that was refused, queues nothing.
    ///
    /// A `new` the definition already lists is refused ([`DefinitionsError::OptionExists`]):
    /// its notes and `old`'s would hold one label for good, and a rename back would take both
    /// back. Electron took it and listed the label twice (`:646-669`, no check).
    pub fn rename_option(
        &self,
        name: &str,
        old: &str,
        new: &str,
    ) -> Result<Option<OptionRenameJob>, DefinitionsError> {
        if new.is_empty() {
            return Err(DefinitionsError::Invalid("an option needs a value"));
        }
        let job = OptionRenameJob {
            property: named(name)?.to_owned(),
            from: old.to_owned(),
            to: new.to_owned(),
        };
        let follows = old != new;
        if follows {
            self.records.begin_option_rename(&job)?;
        }
        let renamed = self.change_renaming(name, Some(old), |existing, _| {
            let mut definition =
                existing.ok_or_else(|| DefinitionsError::NotFound(name.to_owned()))?;
            let mut taken = false;
            each_list(&mut definition.kind, |list| {
                taken |= follows && list.iter().any(|o| o.value == new);
            });
            if taken {
                return Err(DefinitionsError::OptionExists(new.to_owned()));
            }
            let mut held = false;
            each_list(&mut definition.kind, |list| {
                for option in list.iter_mut().filter(|o| o.value == old) {
                    held = true;
                    new.clone_into(&mut option.value);
                }
            });
            Ok((Next::Put(definition), held))
        });
        match renamed {
            Ok(true) if follows => Ok(Some(job)),
            outcome => {
                if follows && let Err(error) = self.records.take_back_option_rename(&job) {
                    tracing::warn!(
                        scope = "PropertyDefinitions",
                        "an option rename that did not land stays queued: {error}"
                    );
                }
                outcome.map(|_| None)
            }
        }
    }

    /// Whether `name`'s definition lists the option `value`, in any status category.
    pub fn holds_option(&self, name: &str, value: &str) -> Result<bool, DefinitionsError> {
        self.change(name, |current| {
            let mut held = false;
            if let Some(mut definition) = current {
                each_list(&mut definition.kind, |list| {
                    held |= list.iter().any(|o| o.value == value);
                });
            }
            Ok((Next::Keep, held))
        })
    }

    /// The option renames whose notes have yet to follow, oldest first.
    pub fn option_renames(&self) -> Result<Vec<OptionRenameJob>, DefinitionsError> {
        let queue = self.records.option_renames()?;
        if let Some(why) = queue.dropped {
            tracing::warn!(
                scope = "PropertyDefinitions",
                "dropped an option rename queue, its notes keep the old option: {why}"
            );
        }
        Ok(queue.jobs)
    }

    /// Clears `job` once its notes followed it.
    pub fn finish_option_rename(&self, job: &OptionRenameJob) -> Result<(), DefinitionsError> {
        Ok(self.records.finish_option_rename(job)?)
    }

    /// Counts a run that held `job` for a note to try again; the runs that held it so far.
    pub fn hold_option_rename(&self, job: &OptionRenameJob) -> Result<u32, DefinitionsError> {
        Ok(self.records.hold_option_rename(job)?)
    }
}
