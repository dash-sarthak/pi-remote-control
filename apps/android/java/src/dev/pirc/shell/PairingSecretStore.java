package dev.pirc.shell;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Log;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * The phone's pairing secret at rest: AES/GCM under a non-exportable Android Keystore key, in the
 * app's private storage, so neither another app nor a pulled file yields the secret. Pure format
 * handling lives in {@link PairingSecret}; this class is the device-bound half and is exercised on
 * the phone, not on the JVM.
 */
public final class PairingSecretStore {
  /** The file in the app's private storage holding the encrypted secret. */
  static final String FILE = "pairing-secret";

  private static final String KEY_ALIAS = "pirc-pairing-secret";
  private static final String KEYSTORE = "AndroidKeyStore";
  private static final String TRANSFORM = "AES/GCM/NoPadding";
  private static final int IV_BYTES = 12;
  private static final int TAG_BITS = 128;

  private final Context context;

  /**
   * @param context the shell's context, whose private storage holds the file
   */
  public PairingSecretStore(Context context) {
    this.context = context;
  }

  /**
   * Stores the secret, replacing any earlier one. The Keystore key requires randomized encryption,
   * so the keystore picks the fresh GCM IV itself; the file frames it as IV, then ciphertext.
   *
   * @param secret the phone's secret; 64 lowercase hex characters
   * @throws IllegalArgumentException when the secret is malformed
   */
  public void put(String secret) {
    if (!PairingSecret.wellFormed(secret)) {
      throw new IllegalArgumentException("malformed secret");
    }
    try {
      Cipher cipher = Cipher.getInstance(TRANSFORM);
      cipher.init(Cipher.ENCRYPT_MODE, key());
      byte[] sealed = cipher.doFinal(secret.getBytes(StandardCharsets.US_ASCII));
      byte[] iv = cipher.getIV();
      try (java.io.FileOutputStream out = context.openFileOutput(FILE, Context.MODE_PRIVATE)) {
        out.write(iv);
        out.write(sealed);
      }
    } catch (GeneralSecurityException | IOException e) {
      throw new IllegalStateException("could not store the secret", e);
    }
  }

  /**
   * @return the stored secret, or null when none is stored, or it cannot be read back
   */
  public String get() {
    File file = context.getFileStreamPath(FILE);
    if (!file.exists()) {
      return null;
    }
    try (InputStream in = context.openFileInput(FILE)) {
      byte[] iv = in.readNBytes(IV_BYTES);
      byte[] sealed = in.readAllBytes();
      Cipher cipher = Cipher.getInstance(TRANSFORM);
      cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(TAG_BITS, iv));
      return PairingSecret.read(new ByteArrayInputStream(cipher.doFinal(sealed)));
    } catch (GeneralSecurityException | IOException e) {
      Log.e(MainActivity.TAG, "could not read the stored secret", e);
      return null;
    }
  }

  /**
   * @return the Keystore key, creating it first if needed; non-exportable, AES/GCM only
   * @throws GeneralSecurityException when the keystore or the key cannot be used
   */
  private SecretKey key() throws GeneralSecurityException, IOException {
    KeyStore keystore = KeyStore.getInstance(KEYSTORE);
    keystore.load(null);
    if (!keystore.containsAlias(KEY_ALIAS)) {
      KeyGenerator generator = KeyGenerator.getInstance("AES", KEYSTORE);
      generator.init(
          new KeyGenParameterSpec.Builder(
                  KEY_ALIAS,
                  KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
              .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
              .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
              .setKeySize(256)
              .build());
      generator.generateKey();
    }
    return ((KeyStore.SecretKeyEntry) keystore.getEntry(KEY_ALIAS, null)).getSecretKey();
  }
}
