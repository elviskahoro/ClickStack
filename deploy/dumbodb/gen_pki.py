"""Generate the CA and server certificate for the hosted DumboDB.

    uv run --with cryptography python deploy/dumbodb/gen_pki.py <out-dir>

Writes <out-dir>/ca.pem (give to clients as MONGO_CA_PEM) and
<out-dir>/server.pem (certificate + private key, DUMBODB_TLS_CERT_KEY_PEM).
The certificate covers *.proxy.rlwy.net (Railway TCP proxy), *.modal.host (Modal tunnel), localhost and
127.0.0.1. Keep server.pem out of git.
"""
import sys
from pathlib import Path

import datetime as dt, ipaddress
from cryptography import x509
from cryptography.x509.oid import NameOID
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
def key(): return ec.generate_private_key(ec.SECP256R1())
OUT = Path(sys.argv[1])
OUT.mkdir(parents=True, exist_ok=True)
now=dt.datetime.now(dt.timezone.utc)
ca_k=key()
ca_n=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,"clickstack-dumbodb-ca")])
ca=(x509.CertificateBuilder().subject_name(ca_n).issuer_name(ca_n).public_key(ca_k.public_key()).serial_number(x509.random_serial_number()).not_valid_before(now).not_valid_after(now+dt.timedelta(days=3650)).add_extension(x509.BasicConstraints(ca=True,path_length=0),critical=True).add_extension(x509.KeyUsage(digital_signature=True,key_cert_sign=True,crl_sign=True,content_commitment=False,key_encipherment=False,data_encipherment=False,key_agreement=False,encipher_only=False,decipher_only=False),critical=True).sign(ca_k,hashes.SHA256()))
sk=key()
sn=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,"dumbodb")])
san=x509.SubjectAlternativeName([x509.DNSName("dumbodb"),x509.DNSName("localhost"),x509.DNSName("*.proxy.rlwy.net"),x509.DNSName("*.modal.host"),x509.DNSName("*.railway.internal"),x509.IPAddress(ipaddress.ip_address("127.0.0.1"))])
sc=(x509.CertificateBuilder().subject_name(sn).issuer_name(ca_n).public_key(sk.public_key()).serial_number(x509.random_serial_number()).not_valid_before(now).not_valid_after(now+dt.timedelta(days=825)).add_extension(san,critical=False).add_extension(x509.ExtendedKeyUsage([x509.oid.ExtendedKeyUsageOID.SERVER_AUTH]),critical=False).sign(ca_k,hashes.SHA256()))
pem=lambda o: o.public_bytes(serialization.Encoding.PEM)
kp=sk.private_bytes(serialization.Encoding.PEM,serialization.PrivateFormat.PKCS8,serialization.NoEncryption())
(OUT/'ca.pem').open('wb').write(pem(ca))
(OUT/'server.pem').open('wb').write(pem(sc)+kp)
print("ok")
