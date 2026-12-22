use super::{validate_secret_value, ProviderSecretId, SecretError, SecretStore};

pub struct KeyringSecretStore {
    service_name: String,
}

impl KeyringSecretStore {
    pub fn new(service_name: impl Into<String>) -> Self {
        Self {
            service_name: service_name.into(),
        }
    }

    fn entry(&self, key: ProviderSecretId) -> Result<keyring::Entry, SecretError> {
        keyring::Entry::new(&self.service_name, key.as_account_key())
            .map_err(|err| SecretError::Backend(err.to_string()))
    }
}

impl SecretStore for KeyringSecretStore {
    fn set_secret(&self, key: ProviderSecretId, value: &str) -> Result<(), SecretError> {
        let cleaned = validate_secret_value(value)?;
        self.entry(key)?
            .set_password(&cleaned)
            .map_err(|err| SecretError::Backend(err.to_string()))
    }

    fn get_secret(&self, key: ProviderSecretId) -> Result<Option<String>, SecretError> {
        match self.entry(key)?.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(err) => Err(SecretError::Backend(err.to_string())),
        }
    }

    fn delete_secret(&self, key: ProviderSecretId) -> Result<(), SecretError> {
        match self.entry(key)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => Err(SecretError::Backend(err.to_string())),
        }
    }

    fn has_secret(&self, key: ProviderSecretId) -> Result<bool, SecretError> {
        Ok(self.get_secret(key)?.is_some())
    }
}
