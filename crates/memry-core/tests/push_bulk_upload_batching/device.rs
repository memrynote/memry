use super::*;

impl Dev {
    pub(super) fn new(server: &Arc<MockServer>, device_id: &str, seed: u8) -> Self {
        let (pk, sk) = keypair(seed);
        server.register(device_id, &pk);
        let store = Arc::new(MemStore::default());
        store
            .set(SecureStoreKey::DeviceSigningKey, sk.clone())
            .unwrap();
        store
            .set(SecureStoreKey::AccessToken, jwt(device_id).into_bytes())
            .unwrap();
        store
            .set(SecureStoreKey::MasterKey, MASTER_KEY.to_vec())
            .unwrap();
        let dir = tempfile::Builder::new()
            .prefix("bulk-test-")
            .tempdir()
            .unwrap();
        let data = dir.path().join("core");
        std::fs::create_dir_all(&data).unwrap();
        let core = Vault::open("test".into(), data.to_string_lossy().into_owned()).unwrap();
        let vk: [u8; 32] = vault_key().try_into().unwrap();
        core.set_at_rest_key(Some(Zeroizing::new(vk))).unwrap();
        let session = Arc::new(
            AuthSession::new(
                Arc::clone(server) as Arc<dyn Transport>,
                store,
                BASE_URL.into(),
                "desktop".into(),
                DeviceDescriptor {
                    name: device_id.into(),
                    platform: DevicePlatform::Macos,
                    form_factor: None,
                    os_version: None,
                    app_version: "1.0.0".into(),
                    vault_id: None,
                },
                None,
            )
            .unwrap(),
        );
        core.bind_server_vault(VAULT_ID).unwrap();
        core.set_account_binding(&crate::driver_fakes::cloud_binding(&session))
            .unwrap();
        core.db_handle()
            .call_blocking(|conn| {
                conn.execute(
                    "INSERT OR REPLACE INTO meta (key, value) VALUES ('first_sync.completed', '1')",
                    [],
                )
                .map_err(sf)?;
                Ok(())
            })
            .unwrap();
        Self {
            _dir: dir,
            core: Arc::new(core),
            session,
            device_id: device_id.into(),
            secret: sk,
        }
    }

    pub(super) async fn driver(&self) -> SyncDriver {
        self.driver_with_flush(None).await
    }

    pub(super) async fn driver_with_flush(
        &self,
        crdt_flush: Option<Arc<dyn CrdtFlushPacing>>,
    ) -> SyncDriver {
        let cfg = DriverConfig {
            declaration: Declaration::subscribed(),
            first_sync: FirstSyncLimits::ALL,
            max_pages_per_pass: MAX_PAGES_PER_PASS,
            vault_root: None,
            own_writes: None,
            crdt_flush,
            pre_push_hooks: PrePushHooks::default(),
        };
        self.core
            .sync_driver(
                Arc::clone(&self.session),
                Arc::new(Online),
                cfg,
                Vec::new(),
                Vec::new(),
            )
            .await
            .unwrap()
    }

    pub(super) fn seed_fresh_notes(&self, count: usize, with_bodies: bool) {
        let device_id = self.device_id.clone();
        self.core
            .db_handle()
            .call_blocking(move |conn| {
                for i in 0..count {
                    let id = format!("fresh_{i:05}");
                    let title = format!("Note {i}");
                    notes::create(
                        conn,
                        &notes::NewNote {
                            id: &id,
                            title: &title,
                            folder_path: None,
                            content: "",
                            tags: &[],
                            properties: None,
                            emoji: None,
                        },
                        &device_id,
                        NOW_MS,
                    )?
                    .acknowledge();
                    if with_bodies {
                        body_write::edit_block(
                            conn,
                            &id,
                            &BlockEdit::InsertParagraph {
                                after_block_id: None,
                                text: "Fresh body content.".to_owned(),
                                new_block_id: format!("blk_{i:05}"),
                            },
                            &device_id,
                            NOW_MS,
                        )
                        .map_err(sf)?;
                    }
                }
                Ok(())
            })
            .unwrap();
    }

    pub(super) fn outbox_count(&self) -> i64 {
        self.core
            .db_handle()
            .call_blocking(|conn| {
                conn.query_row("SELECT COUNT(*) FROM outbox", [], |r| r.get(0))
                    .map_err(sf)
            })
            .unwrap()
    }

    pub(super) fn read_note_text(&self, doc_id: &str) -> String {
        let doc_id = doc_id.to_owned();
        let device_id = self.device_id.clone();
        self.core
            .db_handle()
            .call_blocking(move |conn| {
                let sink: UpdateSink = Arc::new(|_, _| {});
                let doc = DocumentRegistry::new(&device_id, sink)
                    .get_or_open(&doc_id)
                    .map_err(sf)?;
                for blob in update_log::load_plan(conn, &doc_id).map_err(sf)?.blobs() {
                    doc.apply_durable_update(blob).map_err(sf)?;
                }
                extract_text(&doc).map_err(sf)
            })
            .unwrap()
    }
}
