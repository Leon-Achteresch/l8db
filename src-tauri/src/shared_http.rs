use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

const KEEP_ALIVE: Duration = Duration::from_secs(4);
const REBUILD_AFTER: Duration = Duration::from_secs(60);

pub struct SharedClient<K = ()>(Mutex<Option<(K, Instant, reqwest::Client)>>);

impl<K: PartialEq> SharedClient<K> {
    pub const fn new() -> Self {
        Self(Mutex::new(None))
    }

    pub fn get(
        &self,
        key: K,
        configure: impl FnOnce(reqwest::ClientBuilder) -> reqwest::ClientBuilder,
    ) -> reqwest::Result<reqwest::Client> {
        let mut slot = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((_, _, client)) = slot
            .as_ref()
            .filter(|(seen, built, _)| *seen == key && built.elapsed() < REBUILD_AFTER)
        {
            return Ok(client.clone());
        }
        let builder = reqwest::Client::builder().pool_idle_timeout(KEEP_ALIVE);
        let client = configure(builder).build()?;
        *slot = Some((key, Instant::now(), client.clone()));
        Ok(client)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_client_is_reused_until_its_settings_or_its_age_change() {
        let shared = SharedClient::new();
        let built = std::cell::Cell::new(0);
        let get = |key: u8| {
            shared
                .get(key, |builder| {
                    built.set(built.get() + 1);
                    builder
                })
                .unwrap()
        };
        for _ in 0..100 {
            get(1);
        }
        assert_eq!(built.get(), 1);
        get(2);
        assert_eq!(built.get(), 2);
        if let Some((_, since, _)) = shared.0.lock().unwrap().as_mut() {
            *since = Instant::now().checked_sub(REBUILD_AFTER).unwrap();
        }
        get(2);
        get(2);
        assert_eq!(built.get(), 3);
    }
}
