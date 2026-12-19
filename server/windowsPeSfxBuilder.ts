import crypto from 'crypto';

export interface WindowsSfxOptions {
  folderPrefix: string;
  batName: string;
  appTitle: string;
  shortcutName?: string;
}

/**
 * Shifts all PKZIP Central Directory local-header offsets and the End of Central Directory (EOCD)
 * central-directory start offset by `stubByteLength` so that the appended ZIP archive inside the
 * `.exe` file is 100% spec-compliant from byte 0 for `.NET ZipFile`, WinRAR, 7-Zip, and Python zipfile.
 */
function patchZipOffsetsForSfxStub(zipBuf: Buffer, stubByteLength: number): Buffer {
  const out = Buffer.from(zipBuf);

  // Locate End of Central Directory signature: PK\x05\x06 (0x06054b50) scanning backwards
  let eocdPos = -1;
  const minPos = Math.max(0, out.length - 65558);
  for (let i = out.length - 22; i >= minPos; i--) {
    if (out.readUInt32LE(i) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }

  if (eocdPos === -1) {
    return out;
  }

  const totalEntries = out.readUInt16LE(eocdPos + 10);
  const centralDirSize = out.readUInt32LE(eocdPos + 12);
  const centralDirOffset = out.readUInt32LE(eocdPos + 16);

  if (centralDirOffset + centralDirSize <= out.length && centralDirOffset >= 0) {
    let cursor = centralDirOffset;
    for (let idx = 0; idx < totalEntries && cursor + 46 <= out.length; idx++) {
      const sig = out.readUInt32LE(cursor);
      if (sig !== 0x02014b50) break; // PK\x01\x02

      const fileNameLen = out.readUInt16LE(cursor + 28);
      const extraFieldLen = out.readUInt16LE(cursor + 30);
      const commentLen = out.readUInt16LE(cursor + 32);
      const oldLocalHeaderOffset = out.readUInt32LE(cursor + 42);

      if (oldLocalHeaderOffset !== 0xffffffff) {
        out.writeUInt32LE((oldLocalHeaderOffset + stubByteLength) >>> 0, cursor + 42);
      }

      cursor += 46 + fileNameLen + extraFieldLen + commentLen;
    }

    if (centralDirOffset !== 0xffffffff) {
      out.writeUInt32LE((centralDirOffset + stubByteLength) >>> 0, eocdPos + 16);
    }
  }

  return out;
}

/**
 * Generates a native 9216-byte Windows x86-64 (PE32+) Console Self-Extracting Installer Stub.
 * Compatible with Windows 10 / 11 (Windows PowerShell 5.1 / .NET Framework 4.5+):
 *   1. Reads its own full Unicode path via `GetModuleFileNameW`
 *   2. Stores it in `XJ_SFX_EXE` via `SetEnvironmentVariableW`
 *   3. Extracts all entries using .NET 4.5+ `ZipFile::OpenRead` + `ZipFileExtensions::ExtractToFile(..., $true)`
 *      (auto-redirecting to `%LOCALAPPDATA%\XunjieTikTok` if launched directly inside WinRAR Temp!)
 *   4. Creates a Windows Desktop `.lnk` shortcut and starts the launcher `.bat` script.
 */
function buildPe64SfxStub(options: WindowsSfxOptions): Buffer {
  const STUB_SIZE = 0x6400; // 25600 bytes (0x200 headers + 0x200 .text + 0x6000 .data)
  const buf = Buffer.alloc(STUB_SIZE, 0);

  // 1. DOS Header [0x0000 .. 0x007F]
  buf.write('MZ', 0x0000, 'ascii');
  buf.writeUInt16LE(0x0090, 0x0002);
  buf.writeUInt16LE(0x0003, 0x0004);
  buf.writeUInt16LE(0x0004, 0x0008);
  buf.writeUInt16LE(0xffff, 0x000c);
  buf.writeUInt16LE(0x00b8, 0x0010);
  buf.writeUInt16LE(0x0040, 0x0018);
  buf.writeUInt32LE(0x00000080, 0x003c); // e_lfanew -> 0x0080

  // Classic 16-bit DOS stub at 0x0040
  const dosStubHex =
    '0e1fba0e00b409cd21b8014ccd21546869732070726f6772616d2063616e6e6f742062652072756e20696e20444f53206d6f64652e0d0d0a2400000000000000';
  Buffer.from(dosStubHex, 'hex').copy(buf, 0x0040);

  // 2. PE Signature + IMAGE_FILE_HEADER [0x0080 .. 0x0097]
  buf.write('PE\0\0', 0x0080, 'ascii');
  buf.writeUInt16LE(0x8664, 0x0084); // Machine: AMD64
  buf.writeUInt16LE(2, 0x0086); // NumberOfSections: .text, .data
  buf.writeUInt32LE(Math.floor(Date.now() / 1000) >>> 0, 0x0088); // TimeDateStamp
  buf.writeUInt16LE(0x00f0, 0x0094); // SizeOfOptionalHeader: 240
  buf.writeUInt16LE(0x0023, 0x0096); // Characteristics: RELOCS_STRIPPED | EXECUTABLE_IMAGE | LARGE_ADDRESS_AWARE

  // 3. IMAGE_OPTIONAL_HEADER64 [0x0098 .. 0x0187]
  buf.writeUInt16LE(0x020b, 0x0098); // Magic: PE32+
  buf.writeUInt8(14, 0x009a); // MajorLinkerVersion
  buf.writeUInt8(0, 0x009b);
  buf.writeUInt32LE(0x00000200, 0x009c); // SizeOfCode
  buf.writeUInt32LE(0x00006000, 0x00a0); // SizeOfInitializedData (24 KB .data)
  buf.writeUInt32LE(0x00000000, 0x00a4); // SizeOfUninitializedData
  buf.writeUInt32LE(0x00001000, 0x00a8); // AddressOfEntryPoint (.text)
  buf.writeUInt32LE(0x00001000, 0x00ac); // BaseOfCode
  buf.writeBigUInt64LE(0x0000000140000000n, 0x00b0); // ImageBase
  buf.writeUInt32LE(0x00001000, 0x00b8); // SectionAlignment
  buf.writeUInt32LE(0x00000200, 0x00bc); // FileAlignment
  buf.writeUInt16LE(6, 0x00c0); // MajorOperatingSystemVersion
  buf.writeUInt16LE(0, 0x00c2);
  buf.writeUInt16LE(6, 0x00c8); // MajorSubsystemVersion (Windows Vista/7/10/11)
  buf.writeUInt16LE(0, 0x00ca);
  buf.writeUInt32LE(0x00008000, 0x00d0); // SizeOfImage (0x0000 + .text 0x1000 + .data 0x2000..0x7FFF)
  buf.writeUInt32LE(0x00000200, 0x00d4); // SizeOfHeaders
  buf.writeUInt32LE(0x00000000, 0x00d8); // CheckSum
  buf.writeUInt16LE(3, 0x00dc); // Subsystem: WINDOWS_CUI
  buf.writeUInt16LE(0x8100, 0x00de); // DllCharacteristics: NX_COMPAT | TERMINAL_SERVER_AWARE
  buf.writeBigUInt64LE(0x0000000000100000n, 0x00e0); // SizeOfStackReserve
  buf.writeBigUInt64LE(0x0000000000004000n, 0x00e8); // SizeOfStackCommit
  buf.writeBigUInt64LE(0x0000000000100000n, 0x00f0); // SizeOfHeapReserve
  buf.writeBigUInt64LE(0x0000000000004000n, 0x00f8); // SizeOfHeapCommit
  buf.writeUInt32LE(16, 0x0104); // NumberOfRvaAndSizes

  // DataDirectory[1]: Import Table at RVA 0x2000 (40 bytes)
  buf.writeUInt32LE(0x00002000, 0x0110);
  buf.writeUInt32LE(40, 0x0114);
  // DataDirectory[12]: IAT at RVA 0x2058 (48 bytes)
  buf.writeUInt32LE(0x00002058, 0x0168);
  buf.writeUInt32LE(48, 0x016c);

  // 4. Section Headers [0x0188 .. 0x01D7]
  // Section 0: .text (RVA 0x1000, File 0x0200, Size 0x0200)
  buf.write('.text', 0x0188, 'ascii');
  buf.writeUInt32LE(0x00000200, 0x0190); // VirtualSize
  buf.writeUInt32LE(0x00001000, 0x0194); // VirtualAddress
  buf.writeUInt32LE(0x00000200, 0x0198); // SizeOfRawData
  buf.writeUInt32LE(0x00000200, 0x019c); // PointerToRawData
  buf.writeUInt32LE(0x60000020, 0x01ac); // CNT_CODE | MEM_EXECUTE | MEM_READ

  // Section 1: .data (RVA 0x2000, File 0x0400, Size 0x6000)
  buf.write('.data', 0x01b0, 'ascii');
  buf.writeUInt32LE(0x00006000, 0x01b8); // VirtualSize
  buf.writeUInt32LE(0x00002000, 0x01bc); // VirtualAddress
  buf.writeUInt32LE(0x00006000, 0x01c0); // SizeOfRawData
  buf.writeUInt32LE(0x00000400, 0x01c4); // PointerToRawData
  buf.writeUInt32LE(0xc0000040, 0x01d4); // CNT_INITIALIZED_DATA | MEM_READ | MEM_WRITE

  // Helper: map .data RVA (0x2000..0x7FFF) -> file offset (0x0400..0x63FF)
  const dataOff = (rva: number) => 0x0400 + (rva - 0x2000);

  // 5. Populate .data Imports & Runtime Structures
  const RVA_ILT = 0x2028;
  const RVA_IAT = 0x2058;
  const RVA_DLL_NAME = 0x2088;
  const RVA_HN_GET_MOD = 0x2098;
  const RVA_HN_SET_ENV = 0x20b0;
  const RVA_HN_CREATE_PROC = 0x20cc;
  const RVA_HN_WAIT_OBJ = 0x20e0;
  const RVA_HN_EXIT_PROC = 0x20f8;

  const RVA_ENV_NAME = 0x2110;
  const RVA_STARTUPINFO = 0x2130;
  const RVA_PROCINFO = 0x21a0;
  const RVA_CMDLINE = 0x21c0; // 22,848 bytes available up to 0x7B00
  const RVA_SELFPATH = 0x7b00; // 1,280 bytes available up to 0x8000

  // IMAGE_IMPORT_DESCRIPTOR[0] at RVA 0x2000
  buf.writeUInt32LE(RVA_ILT, dataOff(0x2000)); // OriginalFirstThunk
  buf.writeUInt32LE(0, dataOff(0x2004)); // TimeDateStamp
  buf.writeUInt32LE(0, dataOff(0x2008)); // ForwarderChain
  buf.writeUInt32LE(RVA_DLL_NAME, dataOff(0x200c)); // Name
  buf.writeUInt32LE(RVA_IAT, dataOff(0x2010)); // FirstThunk

  const hnRvas = [
    BigInt(RVA_HN_GET_MOD),
    BigInt(RVA_HN_SET_ENV),
    BigInt(RVA_HN_CREATE_PROC),
    BigInt(RVA_HN_WAIT_OBJ),
    BigInt(RVA_HN_EXIT_PROC),
    0n,
  ];
  hnRvas.forEach((val, idx) => {
    buf.writeBigUInt64LE(val, dataOff(RVA_ILT + idx * 8));
    buf.writeBigUInt64LE(val, dataOff(RVA_IAT + idx * 8));
  });

  buf.write('KERNEL32.dll\0', dataOff(RVA_DLL_NAME), 'ascii');
  const writeHintName = (rva: number, fnName: string) => {
    const pos = dataOff(rva);
    buf.writeUInt16LE(0, pos); // Hint = 0
    buf.write(`${fnName}\0`, pos + 2, 'ascii');
  };
  writeHintName(RVA_HN_GET_MOD, 'GetModuleFileNameW');
  writeHintName(RVA_HN_SET_ENV, 'SetEnvironmentVariableW');
  writeHintName(RVA_HN_CREATE_PROC, 'CreateProcessW');
  writeHintName(RVA_HN_WAIT_OBJ, 'WaitForSingleObject');
  writeHintName(RVA_HN_EXIT_PROC, 'ExitProcess');

  // UTF-16LE Environment variable name "XJ_SFX_EXE\0"
  buf.write('XJ_SFX_EXE\0', dataOff(RVA_ENV_NAME), 'utf16le');

  // STARTUPINFOW.cb = 104
  buf.writeUInt32LE(104, dataOff(RVA_STARTUPINFO));

  // Build PowerShell 5.1 (.NET Framework 4.5+) compatible self-extractor & Desktop shortcut creator
  const safeFolder = options.folderPrefix.replace(/'/g, '');
  const safeBat = options.batName.replace(/'/g, '');
  const safeTitle = options.appTitle.replace(/'/g, '');
  const safeShortcut = (options.shortcutName || safeTitle).replace(/[\\/:*?"<>|']/g, '_');

  const psRawScript = [
    `$ErrorActionPreference = 'Stop'`,
    `try {`,
    `  Write-Host '================================================================' -ForegroundColor Cyan`,
    `  Write-Host '  [金狮集团 · 优选传媒 安装向导] 正在安装 ${safeTitle}' -ForegroundColor Cyan`,
    `  Write-Host '================================================================' -ForegroundColor Cyan`,
    `  $exe = $env:XJ_SFX_EXE`,
    `  $srcDir = Split-Path -Parent $exe`,
    `  $tmpBase = [IO.Path]::GetTempPath().TrimEnd('\\')`,
    `  if ($srcDir.StartsWith($tmpBase, [StringComparison]::OrdinalIgnoreCase)) {`,
    `    $root = Join-Path $env:LOCALAPPDATA 'GoldenLionMedia'`,
    `  } else {`,
    `    $root = $srcDir`,
    `  }`,
    `  if (!(Test-Path $root)) { New-Item -ItemType Directory -Force -Path $root | Out-Null }`,
    `  $dst = Join-Path $root '${safeFolder}'`,
    `  Write-Host ('[1/3] 正在解压程序文件至: ' + $dst) -ForegroundColor Yellow`,
    `  Add-Type -AssemblyName System.IO.Compression`,
    `  Add-Type -AssemblyName System.IO.Compression.FileSystem`,
    `  $za = [IO.Compression.ZipFile]::OpenRead($exe)`,
    `  try {`,
    `    foreach ($e in $za.Entries) {`,
    `      $rel = $e.FullName -replace '/', '\\'`,
    `      $outPath = Join-Path $root $rel`,
    `      if ([string]::IsNullOrEmpty($e.Name)) {`,
    `        if (!(Test-Path $outPath)) { New-Item -ItemType Directory -Force -Path $outPath | Out-Null }`,
    `      } else {`,
    `        $pDir = Split-Path -Parent $outPath`,
    `        if (!(Test-Path $pDir)) { New-Item -ItemType Directory -Force -Path $pDir | Out-Null }`,
    `        [IO.Compression.ZipFileExtensions]::ExtractToFile($e, $outPath, $true)`,
    `      }`,
    `    }`,
    `  } finally { $za.Dispose() }`,
    `  $batFull = Join-Path $dst '${safeBat}'`,
    `  try {`,
    `    $desk = [Environment]::GetFolderPath('Desktop')`,
    `    if ($desk -and (Test-Path $desk)) {`,
    `      $ws = New-Object -ComObject WScript.Shell`,
    `      $lnk = $ws.CreateShortcut((Join-Path $desk '${safeShortcut}.lnk'))`,
    `      $lnk.TargetPath = $batFull`,
    `      $lnk.WorkingDirectory = $dst`,
    `      $lnk.Save()`,
    `      Write-Host ('[2/3] 已生成桌面快捷方式: ${safeShortcut}') -ForegroundColor Green`,
    `    }`,
    `  } catch {}`,
    `  Write-Host '[3/3] 解压完成，正在启动服务窗口...' -ForegroundColor Green`,
    `  Start-Process -FilePath $batFull -WorkingDirectory $dst`,
    `} catch {`,
    `  Write-Host ('[安装异常] ' + $_.Exception.Message) -ForegroundColor Red`,
    `  Read-Host '按回车键关闭窗口'`,
    `}`,
  ].join('\n');

  const psCompact = psRawScript
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('; ');
  const encodedPsBase64 = Buffer.from(psCompact, 'utf16le').toString('base64');
  const fullCmdLine = `powershell.exe -NoProfile -ExecutionPolicy Bypass -EncodedCommand ${encodedPsBase64}\0`;
  const cmdEncoded = Buffer.from(fullCmdLine, 'utf16le');
  const maxCmdBytes = (RVA_SELFPATH - RVA_CMDLINE) - 4;
  if (cmdEncoded.length > maxCmdBytes) {
    throw new Error(`SFX encoded command exceeds .data capacity (${cmdEncoded.length} > ${maxCmdBytes})`);
  }
  cmdEncoded.copy(buf, dataOff(RVA_CMDLINE));

  // 6. Emit x86-64 Machine Code in .text [file 0x0200, RVA 0x1000]
  const code = buf.subarray(0x0200, 0x0400);
  let p = 0;

  const emit = (...bytes: number[]) => {
    for (const b of bytes) {
      code[p++] = b & 0xff;
    }
  };
  const emitU32 = (val: number) => {
    code.writeInt32LE(val, p);
    p += 4;
  };
  const emitRipDisp = (targetRva: number) => {
    const nextInstrRva = 0x1000 + p + 4;
    emitU32(targetRva - nextInstrRva);
  };

  // sub rsp, 0x58 (aligns stack to 16 bytes + 32B shadow space + 6 stack args)
  emit(0x48, 0x83, 0xec, 0x58);

  // GetModuleFileNameW(NULL, &wSelfPath, 512)
  emit(0x31, 0xc9); // xor ecx, ecx
  emit(0x48, 0x8d, 0x15); // lea rdx, [rip + RVA_SELFPATH]
  emitRipDisp(RVA_SELFPATH);
  emit(0x41, 0xb8); // mov r8d, 512
  emitU32(512);
  emit(0xff, 0x15); // call [rip + IAT_GetModuleFileNameW]
  emitRipDisp(RVA_IAT + 0);

  // SetEnvironmentVariableW(L"XJ_SFX_EXE", &wSelfPath)
  emit(0x48, 0x8d, 0x0d); // lea rcx, [rip + RVA_ENV_NAME]
  emitRipDisp(RVA_ENV_NAME);
  emit(0x48, 0x8d, 0x15); // lea rdx, [rip + RVA_SELFPATH]
  emitRipDisp(RVA_SELFPATH);
  emit(0xff, 0x15); // call [rip + IAT_SetEnvironmentVariableW]
  emitRipDisp(RVA_IAT + 8);

  // CreateProcessW(NULL, &wCmdLine, NULL, NULL, FALSE, 0, NULL, NULL, &STARTUPINFOW, &PROCESS_INFORMATION)
  emit(0x31, 0xc9); // xor ecx, ecx
  emit(0x48, 0x8d, 0x15); // lea rdx, [rip + RVA_CMDLINE]
  emitRipDisp(RVA_CMDLINE);
  emit(0x45, 0x31, 0xc0); // xor r8d, r8d
  emit(0x45, 0x31, 0xc9); // xor r9d, r9d

  // Zero [rsp+0x20], [rsp+0x28], [rsp+0x30], [rsp+0x38]
  emit(0x31, 0xc0); // xor eax, eax
  emit(0x48, 0x89, 0x44, 0x24, 0x20); // mov [rsp+0x20], rax
  emit(0x48, 0x89, 0x44, 0x24, 0x28); // mov [rsp+0x28], rax
  emit(0x48, 0x89, 0x44, 0x24, 0x30); // mov [rsp+0x30], rax
  emit(0x48, 0x89, 0x44, 0x24, 0x38); // mov [rsp+0x38], rax

  // [rsp+0x40] = &STARTUPINFOW
  emit(0x48, 0x8d, 0x05); // lea rax, [rip + RVA_STARTUPINFO]
  emitRipDisp(RVA_STARTUPINFO);
  emit(0x48, 0x89, 0x44, 0x24, 0x40); // mov [rsp+0x40], rax

  // [rsp+0x48] = &PROCESS_INFORMATION
  emit(0x48, 0x8d, 0x05); // lea rax, [rip + RVA_PROCINFO]
  emitRipDisp(RVA_PROCINFO);
  emit(0x48, 0x89, 0x44, 0x24, 0x48); // mov [rsp+0x48], rax

  emit(0xff, 0x15); // call [rip + IAT_CreateProcessW]
  emitRipDisp(RVA_IAT + 16);

  // test eax, eax; jz skip_wait
  emit(0x85, 0xc0);
  const jzOffsetPos = p + 1;
  emit(0x74, 0x00);
  const waitStart = p;

  // WaitForSingleObject(pi.hProcess, INFINITE)
  emit(0x48, 0x8b, 0x0d); // mov rcx, [rip + RVA_PROCINFO]
  emitRipDisp(RVA_PROCINFO);
  emit(0xba, 0xff, 0xff, 0xff, 0xff); // mov edx, 0xFFFFFFFF
  emit(0xff, 0x15); // call [rip + IAT_WaitForSingleObject]
  emitRipDisp(RVA_IAT + 24);

  code[jzOffsetPos] = (p - waitStart) & 0xff;

  // ExitProcess(0)
  emit(0x31, 0xc9); // xor ecx, ecx
  emit(0xff, 0x15); // call [rip + IAT_ExitProcess]
  emitRipDisp(RVA_IAT + 32);
  emit(0xcc); // int3

  return buf;
}

export function buildWindowsSfxExe(
  zipPayload: Buffer,
  options: WindowsSfxOptions
): { exeBuffer: Buffer; sha256: string } {
  const peStub = buildPe64SfxStub(options);
  const calibratedZip = patchZipOffsetsForSfxStub(zipPayload, peStub.length);
  const exeBuffer = Buffer.concat([peStub, calibratedZip]);
  const sha256 = crypto.createHash('sha256').update(exeBuffer).digest('hex');
  return { exeBuffer, sha256 };
}
