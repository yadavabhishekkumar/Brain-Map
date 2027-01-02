import { useEffect, useState } from 'react';
import { api } from '../api';
import { deriveKey, setKey, randomSalt, makeVerifier, verifyPassphrase } from '../e2ee';

export default function PassphraseModal({ onUnlocked, onClose }) {
  const [passphrase, setPassphrase] = useState('');
  const [confirm, setConfirm] = useState('');
  const [isNew, setIsNew] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let mounted = true;
    api
      .getEncryption()
      .then((r) => {
        if (mounted) setIsNew(!(r && r.salt));
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);

  const submit = async () => {
    if (!passphrase) {
      setError('Enter a passphrase.');
      return;
    }
    if (isNew && passphrase !== confirm) {
      setError('Passphrases do not match.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (isNew) {
        const salt = randomSalt();
        const key = await deriveKey(passphrase, salt);
        setKey(key);
        const verifier = await makeVerifier();
        await api.setEncryption(salt, verifier);
      } else {
        const rec = await api.getEncryption();
        const key = await deriveKey(passphrase, rec.salt);
        const ok = await verifyPassphrase(key, rec.verifier);
        if (!ok) {
          setError('Incorrect passphrase.');
          setBusy(false);
          return;
        }
        setKey(key);
      }
      onUnlocked();
    } catch (e) {
      setError(e.message || 'Could not set up encryption.');
      setBusy(false);
    }
  };

  return (
    <div className="export-overlay" onClick={onClose}>
      <div className="export-popup" onClick={(e) => e.stopPropagation()}>
        <div className="export-popup-head">
          <strong>{isNew ? 'Set an encryption passphrase' : 'Enter your encryption passphrase'}</strong>
          <button className="export-popup-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <p className="muted" style={{ fontSize: 13, margin: 0, lineHeight: 1.5 }}>
          {isNew
            ? 'This passphrase encrypts your notes end-to-end. Keep it safe — it cannot be recovered.'
            : 'Enter the passphrase used to encrypt this canvas.'}
        </p>
        <input
          className="passphrase-input"
          type="password"
          value={passphrase}
          onChange={(e) => setPassphrase(e.target.value)}
          placeholder="Passphrase"
          autoFocus
        />
        {isNew && (
          <input
            className="passphrase-input"
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder="Confirm passphrase"
          />
        )}
        {error && <div className="ai-error">{error}</div>}
        <div className="export-preview-actions">
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={submit} disabled={busy}>
            {busy ? 'Working…' : isNew ? 'Set passphrase' : 'Unlock'}
          </button>
        </div>
      </div>
    </div>
  );
}
