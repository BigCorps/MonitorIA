"""Windows current-user DPAPI vault; directory ACL is an installer prerequisite.
The dedicated service identity must provision and open the vault itself.
Never use LocalMachine DPAPI, which permits other users to decrypt a blob.
"""
import ctypes as C
from ctypes import wintypes as W
from pathlib import Path
import json
import os
import tempfile
import re
from control import Scope, Control, exact, string, integer

class Blob(C.Structure):
    _fields_=[("cbData", W.DWORD),("pbData", C.POINTER(C.c_ubyte))]

def dpapi(data, decrypt=False):
    if os.name!="nt":
        raise OSError("windows_required")
    if not isinstance(data,bytes) or not 0<len(data)<=1024*1024:
        raise ValueError("invalid_vault_blob")
    source=C.create_string_buffer(data)
    src=Blob(len(data),C.cast(source,C.POINTER(C.c_ubyte)))
    dst=Blob()
    crypt=C.WinDLL("crypt32",use_last_error=True)
    kernel=C.WinDLL("kernel32",use_last_error=True)
    fn=crypt.CryptUnprotectData if decrypt else crypt.CryptProtectData
    fn.argtypes=[C.POINTER(Blob),C.c_void_p,C.c_void_p,C.c_void_p,C.c_void_p,W.DWORD,C.POINTER(Blob)]
    fn.restype=W.BOOL
    kernel.LocalFree.argtypes=[C.c_void_p]
    kernel.LocalFree.restype=C.c_void_p
    try:
        if not fn(C.byref(src),None,None,None,None,1,C.byref(dst)):
            raise OSError("vault_crypt_failed")
        return C.string_at(dst.pbData,dst.cbData)
    finally:
        C.memset(source,0,len(data))
        if dst.pbData:
            C.memset(dst.pbData,0,dst.cbData)
            kernel.LocalFree(C.cast(dst.pbData,C.c_void_p))

def scope_dict(scope):
    return dict(connectorId=scope.connector_id,organizationId=scope.organization_id,siteId=scope.site_id)

class Vault:
    def __init__(self, directory, *, protect=None, unprotect=None):
        self.directory=Path(directory)
        if not self.directory.is_dir():
            raise ValueError("private_directory_required")
        self.protect=protect or dpapi
        self.unprotect=unprotect or (lambda b:dpapi(b,True))
    def _read(self,name):
        p=self.directory/name
        if p.is_symlink():
            raise ValueError("invalid_vault_path")
        with p.open("rb") as f:
            data=f.read(1024*1024+1)
        if len(data)>1024*1024:
            raise ValueError("vault_size_limit")
        return json.loads(self.unprotect(data))
    def _write(self,name,value,*,new=False):
        target=self.directory/name
        if target.is_symlink() or (new and target.exists()):
            raise ValueError("vault_already_exists_or_invalid")
        protected=self.protect(json.dumps(value,separators=(",",":")).encode())
        fd,tmp=tempfile.mkstemp(dir=self.directory,prefix=".vault-")
        try:
            with os.fdopen(fd,"wb") as f:
                f.write(protected)
                f.flush()
                os.fsync(f.fileno())
            if new:
                # Single service writer; hard link also rejects a concurrently created target.
                os.link(tmp,target)
            else:
                os.replace(tmp,target)
        finally:
            if os.path.exists(tmp):
                os.unlink(tmp)
    def has_identity(self):
        return (self.directory/"identity.bin").exists()
    def save_identity(self,scope,credential):
        if not re.fullmatch(r"mtp_[A-Za-z0-9_-]{43}",credential):
            raise ValueError("invalid_module_credential")
        self._write("identity.bin",dict(scope=scope_dict(scope),credential=credential),new=True)
    def identity(self):
        v=self._read("identity.bin")
        exact(v,("scope","credential"))
        if not re.fullmatch(r"mtp_[A-Za-z0-9_-]{43}",v["credential"]):
            raise ValueError("invalid_module_credential")
        return Scope.parse(v["scope"]),v["credential"]
    def save_database_credentials(self,scope,user,password,target):
        string(user,128); string(password,512); string(target,1024)
        if user.strip().upper() in ("SYSDBA","RDB$ADMIN"):
            raise ValueError("restricted_account_required")
        if self.identity()[0]!=scope:
            raise ValueError("vault_scope_mismatch")
        self._write("database.bin",dict(scope=scope_dict(scope),user=user,password=password,target=target))
    def database_credentials(self,scope,target):
        v=self._read("database.bin")
        exact(v,("scope","user","password","target"))
        if Scope.parse(v["scope"])!=scope or v["target"]!=target:
            raise ValueError("vault_scope_or_database_mismatch")
        return string(v["user"],128),string(v["password"],512)
    def persist_control(self,c):
        if self.identity()[0]!=c.scope:
            raise ValueError("vault_scope_mismatch")
        self._write("control.bin",dict(scope=scope_dict(c.scope),revision=c.revision,config=c.config,paused=c.paused))
    def restore_control(self):
        scope,_=self.identity()
        if not (self.directory/"control.bin").exists():
            return Control(scope)
        v=self._read("control.bin")
        exact(v,("scope","revision","config","paused"))
        if Scope.parse(v["scope"])!=scope or type(v["paused"]) is not bool:
            raise ValueError("vault_scope_mismatch")
        # Deliberately never persist lease: a reboot must renew authorization.
        return Control(scope,integer(v["revision"],0,2**53-1),v["config"],v["paused"])
