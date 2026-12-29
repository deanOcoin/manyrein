// Detects the type of a file by its content, never by its name, and finds files embedded in
// other files.
import { X509Certificate } from "node:crypto";
import { inflateSync, constants } from "node:zlib";
import { count, decodeText, finder, isText, nameOf, numbersIn, textAt } from "./files-bytes.mjs";

const at = (offset, text) => (source) => source.slice(offset, text.length).toString("latin1") === text;

// [name, usual extensions, magic bytes (latin1) or a function that tests the source]
const KINDS = {
  program: [
    [
      "Windows program (PE)",
      "exe dll sys scr ocx cpl efi drv mui ax com pyd node",
      (source, head) => head.startsWith("MZ") && at(numbersIn(source.slice(60, 4)).u32(0), "PE\0\0")(source),
    ],
    ["ELF program or library", "elf so o ko bin axf out run node", /^\x7fELF[\x01\x02][\x01\x02]/],
    ["DOS program", "exe com", /^MZ|^ZM/],
    [
      "Mach-O program for several processors",
      "dylib bundle o a so node",
      /^\xca\xfe\xba[\xbe\xbf]\0\0\0[\x01-\x12]\0{0,3}[\x01\x07\x0c\x12]/,
    ],
    [
      "Mach-O program or library",
      "dylib bundle o so node kext",
      /^(?:\xce|\xcf)\xfa\xed\xfe|^\xfe\xed\xfa[\xce\xcf]/,
    ],
    ["Java class", "class", /^\xca\xfe\xba\xbe\0[\s\S]\0[\x2d-\x7e]/],
    ["Java Pack200 archive", "pack", /^\xca\xfe\xd0\x0d/],
    ["Android DEX code", "dex", /^dex\n0\d\d\0/],
    ["Android optimized code", "odex vdex oat art cdex", /^(?:dey\n0|vdex|oat\n|art\n|cdex)/],
    ["WebAssembly", "wasm", /^\0asm[\x01-\x0f]\0/],
    ["Lua bytecode", "luac lua", /^\x1bL(?:ua|J)/],
    ["Python bytecode", "pyc pyo", /^[\s\S][\x0c-\x0f]\r\n[\x00-\x03]\0\0\0/],
    ["LLVM bitcode", "bc", /^BC\xc0\xde|^\xde\xc0\x17\x0b/],
    ["Unix static library", "a lib", /^!<arch>\n(?!debian-binary)/],
    [
      "Windows object file",
      "obj",
      /^(?:\x4c\x01|\x64\x86|\x64\xaa)[\x01-\x60]\0[\s\S]{4}[\s\S]{4}[\s\S]{4}\0\0/,
    ],
    ["Flash movie", "swf", /^[FCZ]WS[\x01-\x40]/],
    ["NES game", "nes", /^NES\x1a/],
  ],
  archive: [
    [
      "ZIP archive",
      "zip jar war ear apk ipa aar docx docm dotx dotm xlsx xlsm xltx xlsb pptx pptm potx ppsx odt ods odp odg epub whl nupkg vsix xpi crx kmz cbz egg sketch 3mf usdz msix appx pages numbers key pth pt npz mcpack aab",
      /^PK(?:\x03\x04|\x05\x06|\x07\x08)/,
    ],
    ["GZIP", "gz tgz svgz emz wmz taz crate cpgz", /^\x1f\x8b/],
    ["BZIP2", "bz2 tbz tbz2 bz", /^BZh[1-9](?:1AY&SY|\x17rE8P\x90)/],
    ["XZ", "xz txz", /^\xfd7zXZ\0/],
    ["LZMA", "lzma", /^\x5d\0\0[\x01-\x80]\0(?:\xff{8}|[\s\S]{4}\0{4})/],
    ["Zstandard", "zst zstd tzst", /^[\x28-\x2f]\xb5\x2f\xfd/],
    ["LZ4", "lz4", /^\x04\x22\x4d\x18|^\x02\x21\x4c\x18/],
    ["lzip", "lz", /^LZIP[\x00\x01]/],
    ["lzop", "lzo", /^\x89LZO\0\r\n\x1a\n/],
    ["Snappy", "sz", /^\xff\x06\0\0sNaPpY/],
    ["Unix compress", "z", /^\x1f[\x9d\xa0]/],
    ["7-Zip archive", "7z", /^7z\xbc\xaf\x27\x1c/],
    ["RAR archive", "rar cbr", /^Rar!\x1a\x07/],
    ["Windows cabinet", "cab msu", /^MSCF\0\0\0\0/],
    ["InstallShield cabinet", "cab hdr", /^ISc\(/],
    ["Debian package", "deb udeb ipk", /^!<arch>\ndebian-binary/],
    ["RPM package", "rpm", /^\xed\xab\xee\xdb/],
    ["macOS installer package (XAR)", "pkg xar safariextz", /^xar!/],
    ["TAR archive", "tar ova gem", at(257, "ustar")],
    ["CPIO archive", "cpio", /^07070[127]|^\xc7\x71|^\x71\xc7/],
    ["ARJ archive", "arj", /^\x60\xea[\s\S]\0/],
    ["LHA archive", "lzh lha", /^[\s\S]{2}-l[hz][0-9ds]-/],
    ["Chrome extension", "crx", /^Cr24/],
    ["Windows image (WIM)", "wim swm esd", /^MSWIM\0\0\0/],
    ["Android backup", "ab", /^ANDROID BACKUP\n/],
    ["Electron archive (asar)", "asar", (source, head) => /^\x04\0\0\0[\s\S]{12}\{"files":/.test(head)],
    ["UPX-packed data", "", /^UPX!/],
  ],
  picture: [
    ["PNG picture", "png apng", /^\x89PNG\r\n\x1a\n/],
    ["JPEG picture", "jpg jpeg jpe jfif thm", /^\xff\xd8\xff/],
    ["GIF picture", "gif", /^GIF8[79]a/],
    ["WebP picture", "webp", /^RIFF[\s\S]{4}WEBP/],
    ["BMP picture", "bmp dib", /^BM[\s\S]{4}\0{4}[\s\S]{3}\0[\x0c\x28\x34\x38\x40\x6c\x7c]\0\0\0/],
    ["Canon raw picture", "cr2", /^II\*\0\x10\0\0\0CR/],
    ["TIFF picture", "tif tiff dng nef arw orf rw2 pef cr2 srw", /^(?:II[*+]\0|MM\0[*+]|IIRO|IIU\0)/],
    [
      "HEIC or AVIF picture",
      "heic heif avif hif",
      /^\0\0\0[\s\S]ftyp(?:hei[cxsm]|hev[cx]|mif1|msf1|avi[fs])/,
    ],
    ["Windows icon", "ico", /^\0\0\x01\0[\x01-\x60]\0[\s\S]{2}[\s\S]\0/],
    ["Windows cursor", "cur", /^\0\0\x02\0[\x01-\x60]\0[\s\S]{2}[\s\S]\0/],
    ["macOS icon", "icns", /^icns\0/],
    ["Photoshop picture", "psd psb", /^8BPS\0[\x01\x02]/],
    ["JPEG 2000 picture", "jp2 j2k jpx jpf jpm", /^\0\0\0\x0cjP  \r\n|^\xff\x4f\xff\x51/],
    ["JPEG XL picture", "jxl", /^\0\0\0\x0cJXL |^\xff\x0a[\s\S]/],
    ["GIMP picture", "xcf", /^gimp xcf/],
    ["OpenEXR picture", "exr", /^\x76\x2f\x31\x01/],
    ["DirectDraw texture", "dds", /^DDS \x7c\0\0\0/],
    ["QOI picture", "qoi", /^qoif/],
    ["Netpbm picture", "pbm pgm ppm pnm pam", /^P[1-7]\s{1,3}[\d#]/],
    ["Radiance picture", "hdr pic", /^#\?R(?:ADIANCE|GBE)\n/],
    ["Windows metafile", "wmf", /^\xd7\xcd\xc6\x9a\0\0/],
    ["Enhanced metafile", "emf", (source, head) => head.startsWith("\x01\0\0\0") && at(40, " EMF")(source)],
    ["PCX picture", "pcx", /^\x0a[\0\x02-\x05]\x01[\x01\x02\x04\x08]/],
    ["FLIF picture", "flif", /^FLIF/],
    ["BPG picture", "bpg", /^BPG\xfb/],
    ["Targa picture", "tga vda icb vst", (source) => at(source.size - 18, "TRUEVISION-XFILE.")(source)],
  ],
  document: [
    ["PDF document", "pdf ai fdf", (source, head) => /^[\s\S]{0,1000}?%PDF-\d/.test(head)],
    [
      "Old Office document or installer (OLE)",
      "doc dot xls xlt ppt pot pps msg msi msp mst vsd pub mpp wps db oft hwp suo",
      /^\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1/,
    ],
    ["RTF document", "rtf doc", /^\s{0,4}\{\\rtf?/],
    ["PostScript", "ps eps ai", /^\x04?%!PS|^\xc5\xd0\xd3\xc6/],
    ["OneNote notebook", "one", /^\xe4\x52\x5c\x7b\x8c\xd8\xa7\x4d/],
    ["Windows help file (CHM)", "chm", /^ITSF[\x02\x03]\0\0\0/],
    ["Mobipocket book", "mobi azw azw3 prc", at(60, "BOOKMOBI")],
    ["DjVu document", "djvu djv", /^AT&TFORM/],
    ["Outlook mailbox", "pst ost", /^!BDN/],
    ["Mailbox (mbox)", "mbox", /^From [^\s\n]{1,200} [^\n]{10,60}\n/],
  ],
  media: [
    ["WAV sound", "wav", /^(?:RIFF|RF64)[\s\S]{4}WAVE/],
    ["AVI video", "avi", /^RIFF[\s\S]{4}AVI /],
    ["MP3 sound", "mp3", /^ID3[\x02-\x04]|^\xff[\xe2\xe3\xf2\xf3\xfa\xfb][\x10-\xef]/],
    ["AAC sound", "aac", /^\xff[\xf0\xf1\xf8\xf9][\x40-\xbf]/],
    ["Ogg sound or video", "ogg oga ogv opus spx", /^OggS\0/],
    ["FLAC sound", "flac", /^fLaC/],
    ["MIDI music", "mid midi kar", /^MThd\0\0\0\x06/],
    ["AIFF sound", "aif aiff aifc", /^FORM[\s\S]{4}AIF[FC]/],
    ["Sun sound", "au snd", /^\.snd\0/],
    ["AMR sound", "amr awb", /^#!AMR/],
    ["Monkey's Audio", "ape", /^MAC /],
    [
      "MP4 or QuickTime video or sound",
      "mp4 m4a m4v mov qt 3gp 3g2 m4b f4v insv",
      /^\0\0[\0\x01][\s\S](?:ftyp|moov|wide|mdat|free|skip)/,
    ],
    ["Matroska or WebM video", "mkv webm mka mks", /^\x1a\x45\xdf\xa3/],
    ["Flash video", "flv", /^FLV\x01/],
    ["Windows Media", "wmv wma asf", /^\x30\x26\xb2\x75\x8e\x66\xcf\x11/],
    ["MPEG video", "mpg mpeg vob m2v", /^\0\0\x01[\xb3\xba]/],
    [
      "MPEG transport stream",
      "ts m2ts mts",
      (source, head) => head[0] === "G" && [188, 376, 564].every((offset) => at(offset, "G")(source)),
    ],
    ["RealMedia", "rm rmvb", /^\.RMF\0/],
  ],
  disk: [
    ["ISO 9660 disc image", "iso img", at(0x8001, "CD001")],
    ["QEMU disk (QCOW)", "qcow2 qcow img", /^QFI\xfb/],
    ["VMware disk", "vmdk", /^KDMV|^COWD|^# Disk DescriptorFile/],
    ["VirtualBox disk", "vdi", at(64, "\x7f\x10\xda\xbe")],
    ["Hyper-V disk", "vhdx vhd avhdx", /^vhdxfile|^conectix/],
    ["SquashFS file system", "squashfs sqfs sqsh snap img bin", /^hsqs|^sqsh/],
    ["CramFS file system", "cramfs img bin", /^\x45\x3d\xcd\x28|^\x28\xcd\x3d\x45/],
    ["JFFS2 file system", "jffs2 img bin", /^\x85\x19[\x01-\x0c][\x20\xe0]|^\x19\x85[\x20\xe0][\x01-\x0c]/],
    ["UBI image", "ubi img bin", /^UBI#\x01/],
    ["UBIFS file system", "ubifs img bin", /^\x31\x18\x10\x06/],
    ["U-Boot image", "uimage img bin", /^\x27\x05\x19\x56/],
    ["Device tree", "dtb dtbo itb", /^\xd0\x0d\xfe\xed/],
    ["Android boot image", "img", /^ANDROID!/],
    ["Android sparse image", "img simg", /^\x3a\xff\x26\xed/],
    ["Router firmware (TRX)", "trx bin img", /^HDR0/],
    ["Encrypted Linux disk (LUKS)", "luks img", /^LUKS\xba\xbe/],
    ["BitLocker disk", "img dd raw", at(3, "-FVE-FS-")],
    ["NTFS file system", "img dd raw ntfs", at(3, "NTFS    ")],
    ["Encrypted Apple disk image", "dmg sparseimage", /^encrcdsa|^cdsaencr/],
    ["Apple disk image", "dmg", (source) => at(source.size - 512, "koly\0\0\0\x04\0\0\x02\0")(source)],
    ["EnCase evidence file", "e01 ex01 l01", /^(?:EVF|LVF)\x09\r\n\xff\0/],
    ["Disk with a GPT partition table", "img dd raw bin", at(512, "EFI PART")],
    [
      "FAT file system",
      "img dd raw ima",
      (source) => at(510, "\x55\xaa")(source) && (at(54, "FAT1")(source) || at(82, "FAT32")(source)),
    ],
    [
      "ext2, ext3 or ext4 file system",
      "img dd raw ext2 ext3 ext4",
      (source) => at(0x438, "\x53\xef")(source),
    ],
    [
      "Disk or boot sector (MBR)",
      "img dd raw bin mbr",
      (source, head) =>
        source.size >= 512 &&
        at(510, "\x55\xaa")(source) &&
        /^(?:\xeb[\s\S]\x90|\xe9|\xfa|\x33\xc0|\xfc|\0{8}|\x31\xc0)/.test(head),
    ],
  ],
  data: [
    ["SQLite database", "sqlite sqlite3 db db3 s3db sl3 gpkg", /^SQLite format 3\0/],
    ["SQLite write-ahead log", "db-wal sqlite-wal", /^\x37\x7f\x06[\x82\x83]/],
    ["Access database", "mdb accdb", /^\0\x01\0\0Standard (?:Jet|ACE) DB/],
    ["Windows ESE database", "edb dit dat sdb", at(4, "\xef\xcd\xab\x89")],
    ["Windows registry hive", "dat hve reg", /^regf/],
    ["Windows event log", "evtx", /^ElfFile\0/],
    ["Windows shortcut", "lnk", /^\x4c\0\0\0\x01\x14\x02\0/],
    ["Windows prefetch file", "pf", (source, head) => /^MAM\x04/.test(head) || at(4, "SCCA")(source)],
    ["Windows crash dump", "dmp mdmp", /^MDMP|^PAGEDU(?:MP|64)/],
    [
      "Network capture (pcap)",
      "pcap cap dmp",
      /^(?:\xa1\xb2(?:\xc3\xd4|\x3c\x4d)|(?:\xd4\xc3|\x4d\x3c)\xb2\xa1)/,
    ],
    [
      "Network capture (pcapng)",
      "pcapng ntar",
      /^\x0a\x0d\x0d\x0a[\s\S]{4}(?:\x1a\x2b\x3c\x4d|\x4d\x3c\x2b\x1a)/,
    ],
    ["Bluetooth capture", "log btsnoop cfa", /^btsnoop\0/],
    ["Network capture (snoop)", "snoop cap", /^snoop\0{3}/],
    ["Binary property list", "plist strings nib", /^bplist0/],
    ["Interface Builder file", "nib", /^NIBArchive/],
    ["Java serialized object", "ser jser", /^\xac\xed\0\x05/],
    [".NET serialized object", "bin resources", /^\0\x01\0\0\0\xff\xff\xff\xff\x01\0\0\0/],
    [
      "Python pickle",
      "pkl pickle p joblib",
      (source, head) =>
        /^\x80[\x02-\x05][\x95}\]()ccq\x8c\x8a]/.test(head) ||
        (source.size > 4 && /^\x80[\x02-\x05]/.test(head) && at(source.size - 1, ".")(source)),
    ],
    ["NumPy array", "npy", /^\x93NUMPY/],
    ["HDF5 data", "h5 hdf5 hdf he5 mat keras", /^\x89HDF\r\n\x1a\n/],
    ["Parquet table", "parquet pq", /^PAR1/],
    ["ORC table", "orc", /^ORC[\s\S]/],
    ["Avro data", "avro", /^Obj\x01/],
    ["MATLAB data", "mat", /^MATLAB 5\.0/],
    ["GGUF model", "gguf", /^GGUF[\x01-\x09]/],
    ["TensorFlow Lite model", "tflite", at(4, "TFL3")],
    ["Redis dump", "rdb", /^REDIS\d{4}/],
    [
      "Berkeley DB",
      "db",
      (source) =>
        ["\x61\x15\x06\0", "\x62\x31\x05\0", "\0\x06\x15\x61", "\0\x05\x31\x62"].some((magic) =>
          at(12, magic)(source),
        ),
    ],
    ["Git pack", "pack", /^PACK\0\0\0[\x02\x03]/],
    ["Git index", "", /^DIRC\0\0\0[\x02-\x04]/],
    ["Translations (gettext)", "mo gmo", /^\xde\x12\x04\x95|^\x95\x04\x12\xde/],
    ["TrueType font", "ttf ttc", /^\0\x01\0\0\0[\x04-\x40]|^ttcf|^true\0/],
    ["OpenType font", "otf", /^OTTO\0/],
    ["Web font", "woff woff2", /^wOF[F2]/],
    ["BitTorrent file", "torrent", /^d\d{1,3}:(?:announce|created by|comment|info|creation date)/],
    ["systemd journal", "journal", /^LPKSHHRH/],
    ["macOS .DS_Store", "ds_store", /^\0\0\0\x01Bud1/],
    ["AppleDouble metadata", "", /^\0\x05\x16\x07\0\x02/],
  ],
  key: [
    ["OpenSSL encrypted file", "enc aes", /^Salted__/],
    ["age encrypted file", "age", /^age-encryption\.org\/v1/],
    ["KeePass passwords", "kdbx kdb", /^\x03\xd9\xa2\x9a[\x65-\x67]\xfb\x4b\xb5/],
    ["Password Safe passwords", "psafe3", /^PWS3/],
    ["Ansible vault", "yml yaml vault", /^\$ANSIBLE_VAULT;/],
    ["Java key store", "jks keystore ks", /^\xfe\xed\xfe\xed\0\0\0[\x01\x02]/],
    ["PKCS #12 key store", "p12 pfx", /^\x30(?:\x82[\s\S]{2}|\x80|\x83[\s\S]{3})\x02\x01\x03\x30/],
    [
      "Signature or certificates (PKCS #7)",
      "p7b p7c p7s p7m rsa dsa ec cat mobileprovision provisionprofile spc",
      /^\x30(?:\x82[\s\S]{2}|\x80|\x83[\s\S]{3})\x06\x09\x2a\x86\x48\x86\xf7\x0d\x01\x07/,
    ],
    [
      "Private key (DER)",
      "der key pk8",
      /^\x30(?:\x82[\s\S]{2}|\x81[\s\S]|[\s\S])\x02\x01[\0\x01](?:\x02\x82|\x02\x81|\x30\x0d|\x30\x05|\x30\x13|\x04\x20)/,
    ],
    ["Certificate (DER)", "der cer crt", /^\x30\x82[\s\S]{2}\x30\x82[\s\S]{2}(?:\xa0\x03\x02\x01|\x02)/],
    [
      "PGP encrypted or signed data",
      "gpg pgp sig asc key",
      /^(?:\x85[\x01-\x04][\s\S]\x03|\x84[\s\S]\x03|\xc1[\s\S]{1,2}\x03|\x8c\x0d\x04|\x99[\x01-\x08][\s\S]\x04|\x98[\s\S]\x04|\xc6[\s\S]{1,2}\x04|\x89[\x01-\x03][\s\S]\x04)/,
    ],
  ],
  text: [
    ["PEM block", "pem crt cer key csr pub asc ca-bundle ppk p7b", /^-----BEGIN [A-Z0-9 ]{3,40}-----/],
    ["PuTTY private key", "ppk", /^PuTTY-User-Key-File-/],
    ["SSH public key", "pub", /^(?:ssh-(?:rsa|dss|ed25519)|ecdsa-sha2-[\w-]{4,20}) AAAA/],
    ["shell script", "sh bash zsh ksh command cgi run", /^#! ?[^\n]{0,80}\b(?:ba|z|da|k)?sh\b/],
    ["Python script", "py pyw cgi", /^#! ?[^\n]{0,80}\bpython/],
    ["Perl script", "pl pm cgi", /^#! ?[^\n]{0,80}\bperl/],
    ["Ruby script", "rb", /^#! ?[^\n]{0,80}\bruby/],
    ["Node.js script", "js mjs cjs", /^#! ?[^\n]{0,80}\b(?:node|deno|bun)\b/],
    ["script", "", /^#! ?\//],
    ["PHP script", "php phtml php3 php5 inc phar", /^\s{0,20}<\?(?:php|=)/i],
    [
      "SVG picture",
      "svg",
      /^\s{0,20}(?:<\?xml[^>]{0,200}>\s{0,20})?(?:<!--[^>]{0,400}-->\s{0,20}){0,3}(?:<!DOCTYPE svg[^>]{0,300}>\s{0,20})?<svg[\s>]/i,
    ],
    [
      "HTML page",
      "html htm xhtml hta shtml asp aspx jsp mht",
      /^\s{0,20}(?:<!--[^>]{0,400}-->\s{0,20}){0,3}<(?:!doctype html|html|head|body|script|meta|title|iframe)[\s>]/i,
    ],
    [
      "property list",
      "plist entitlements mobileconfig strings",
      /^\s{0,20}(?:<\?xml[^>]{0,200}>\s{0,20})?(?:<!DOCTYPE plist[^>]{0,300}>\s{0,20})?<plist[\s>]/i,
    ],
    [
      "XML",
      "xml svg xsd xsl xslt wsdl rss atom config csproj vcxproj nuspec resx manifest kml gpx plist html xhtml xaml rels nib storyboard xib opf ncx dae drawio",
      /^\s{0,20}<\?xml[\s?]/i,
    ],
    [
      "e-mail",
      "eml mht mhtml email",
      /^(?:(?:Received|Return-Path|Delivered-To|From|To|Subject|Date|Message-ID|MIME-Version|Content-Type|X-[\w-]{2,40}|DKIM-Signature|ARC-[\w-]{4,40}|Authentication-Results): ?[^\n]{0,1000}\n(?:[ \t][^\n]{0,1000}\n){0,40}){2}/i,
    ],
    ["contact card", "vcf", /^BEGIN:VCARD/],
    ["calendar", "ics", /^BEGIN:VCALENDAR/],
    ["Windows registry export", "reg", /^(?:Windows Registry Editor Version|REGEDIT4)/],
    ["uuencoded data", "uu uue", /^begin [0-7]{3,4} [^\n]{1,200}\n/],
  ],
};
const ALL = Object.entries(KINDS).flatMap(([group, kinds]) =>
  kinds.map(([name, extensions, test]) => ({
    group,
    name,
    extensions: extensions.split(" ").filter(Boolean),
    test,
  })),
);
const KNOWN = new Set(ALL.flatMap((kind) => kind.extensions));
const PLAIN = new Set(
  "txt text md markdown rst log csv tsv json jsonl ndjson yaml yml toml ini cfg conf env properties js mjs cjs ts tsx jsx css scss less html htm c h cc cpp hpp cs java kt go rs py rb php pl sh bat cmd ps1 psm1 vbs sql tex srt vtt lua swift r gradle tf tfvars lock dot".split(
    " ",
  ),
);

// Extensions that say nothing about the content.
const NEUTRAL = new Set(
  "bin dat data img db raw dd out run key com pack tmp temp bak old orig rom fw cache file part".split(" "),
);
// For these extensions a missing signature is suspicious.
const WELL_KNOWN = new Set(
  "exe dll class dex wasm zip jar apk docx xlsx pptx odt gz bz2 xz 7z rar png jpg jpeg gif webp bmp tif tiff ico psd pdf doc xls ppt rtf wav avi mp3 ogg flac mid mp4 mkv webm flv iso qcow2 sqlite sqlite3 evtx lnk pcap pcapng ttf otf woff woff2 p12 pfx jks kdbx".split(
    " ",
  ),
);
// The only non-text formats that can look like text.
const LOOKS_LIKE_TEXT =
  /^(?:PDF|RTF|PostScript|Mailbox|Radiance|Netpbm|BitTorrent|Ansible|age|VMware|OpenSSL|Android backup)/;

export const SIGNATURES = ALL.length;

const isJson = (text) => {
  if (!/^\s*[[{]/.test(text)) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

/** -> { name, group, extensions }; the group is "" when nothing fits. */
export function kindOf(source) {
  if (!source.size) return { name: "Empty file", group: "", extensions: [] };
  const bytes = source.slice(0, 4096);
  const head = bytes.toString("latin1");
  const text = isText(bytes);
  const found = ALL.find(
    ({ group, name, test }) =>
      (group === "text" ? text : !text || LOOKS_LIKE_TEXT.test(name)) &&
      (typeof test === "function" ? test(source, head) : test.test(head)),
  );
  if (found) return found;
  if (!text) return { name: "Unknown binary data", group: "", extensions: [] };
  if (source.size <= 1 << 20 && isJson(decodeText(source.slice(0, source.size))))
    return {
      name: "JSON",
      group: "text",
      extensions: ["json", "geojson", "ipynb", "map", "webmanifest", "har", "jsonl"],
    };
  return { name: "Text", group: "text", extensions: [] };
}

export const extensionOf = (name) => name.toLowerCase().match(/\.([a-z0-9_-]{1,14})$/)?.[1] ?? "";

/** Describes what is odd about a file name for this content, or returns undefined. */
export function mismatch(name, { name: kind, group, extensions }) {
  const extension = extensionOf(name);
  if (!extension || NEUTRAL.has(extension) || extensions.includes(extension)) return undefined;
  if (group === "text")
    return KNOWN.has(extension) && !PLAIN.has(extension) && !isTextual(extension)
      ? `The name ends in .${extension}, but the content is ${kind === "Text" ? "plain text" : `${/^[aeiou]/i.test(kind) ? "an" : "a"} ${kind}`}.`
      : undefined;
  if (group)
    return KNOWN.has(extension) || PLAIN.has(extension)
      ? `The name ends in .${extension}, but the content is: ${kind}.`
      : undefined;
  if (kind === "Empty file") return undefined;
  if (PLAIN.has(extension)) return `The name ends in .${extension}, but the content is not text.`;
  const expected = WELL_KNOWN.has(extension) && ALL.find((entry) => entry.extensions.includes(extension));
  return expected
    ? `The name ends in .${extension}, but it does not begin like that (${expected.name}). The start may be damaged or changed on purpose.`
    : undefined;
}
const isTextual = (extension) =>
  KINDS.text.some(([, extensions]) => extensions.split(" ").includes(extension));

// ------------------------------------------------------- files in files

const MACHINES = {
  3: "x86",
  8: "MIPS",
  20: "PowerPC",
  21: "PowerPC 64",
  40: "ARM",
  42: "SuperH",
  62: "x86-64",
  183: "ARM64",
  243: "RISC-V",
  258: "LoongArch",
};
const PE_MACHINES = { 0x14c: "x86", 0x8664: "x86-64", 0xaa64: "ARM64", 0x1c4: "ARM" };
const plausibleName = (bytes) => bytes.length > 0 && !/[\0-\x1f]/.test(bytes.toString("latin1"));

// Some checks are slow, and a crafted file can contain nothing but signatures.
const TRIES = { zlib: 4000, certificates: 400 };
export const newTries = () => ({ ...TRIES });

/** Checks that a stream really decompresses, because two magic bytes prove nothing. */
function zlibStream({ source, from, tries }) {
  if (--tries.zlib < 0) return undefined;
  try {
    const out = inflateSync(source.slice(from, 512), {
      finishFlush: constants.Z_SYNC_FLUSH,
      maxOutputLength: 1 << 20,
    });
    return out.length >= 64 ? "" : undefined;
  } catch (error) {
    return error.code === "ERR_BUFFER_TOO_LARGE" ? "" : undefined;
  }
}

function certificate({ source, from, tries }) {
  if (--tries.certificates < 0) return undefined;
  try {
    return nameOf(
      new X509Certificate(source.slice(from, numbersIn(source.slice(from + 2, 2), false).u16(0) + 4)),
    );
  } catch {
    return undefined;
  }
}

// [name, magic bytes, a check that returns a detail, or undefined for a false match]
const HIDDEN = [
  [
    "PNG picture",
    "\x89PNG\r\n\x1a\n",
    (v) => (v.slice(12, 4) === "IHDR" ? `${v.be.u32(16)} x ${v.be.u32(20)}` : undefined),
  ],
  [
    "JPEG picture",
    "\xff\xd8\xff",
    (v) =>
      ([0xc0, 0xc4, 0xdb, 0xfe].includes(v.be.u8(3)) || v.be.u8(3) >> 4 === 0xe) &&
      v.be.u16(4) >= 2 &&
      v.source.slice(v.from + 4 + v.be.u16(4), 1)[0] === 0xff
        ? ""
        : undefined,
  ],
  [
    "GIF picture",
    "GIF8",
    (v) =>
      /^GIF8[79]a/.test(v.slice(0, 6)) && v.le.u16(6) && v.le.u16(8)
        ? `${v.le.u16(6)} x ${v.le.u16(8)}`
        : undefined,
  ],
  [
    "RIFF file",
    "RIFF",
    (v) =>
      v
        .slice(8, 4)
        .match(/^(?:WEBP|WAVE|AVI )$/)?.[0]
        .trim(),
  ],
  ["PDF document", "%PDF-", (v) => v.slice(5, 3).match(/^\d\.\d$/)?.[0]],
  [
    "ZIP entry",
    "PK\x03\x04",
    (v) =>
      v.le.u16(4) < 100 &&
      v.le.u16(8) < 100 &&
      v.le.u16(26) > 0 &&
      v.le.u16(26) < 1024 &&
      plausibleName(v.source.slice(v.from + 30, v.le.u16(26)))
        ? JSON.stringify(
            v.source
              .slice(v.from + 30, v.le.u16(26))
              .toString("utf8")
              .slice(0, 80),
          )
        : undefined,
  ],
  [
    "GZIP data",
    "\x1f\x8b\x08",
    (v) =>
      v.le.u8(3) < 0x20 && [0, 2, 4].includes(v.le.u8(8)) && (v.le.u8(9) <= 13 || v.le.u8(9) === 255)
        ? v.le.u8(3) & 8
          ? JSON.stringify(textAt(v.bytes, 10, 54, "latin1"))
          : ""
        : undefined,
  ],
  ["BZIP2 data", "BZh", (v) => (/^BZh[1-9]1AY&SY/.test(v.slice(0, 10)) ? "" : undefined)],
  ["XZ data", "\xfd7zXZ\0", () => ""],
  [
    "LZMA data",
    "\x5d\0\0",
    (v) => (/^\x5d\0\0[\x01\x02\x04\x08\x10\x20\x40\x80]\0\xff{8}/.test(v.slice(0, 13)) ? "" : undefined),
  ],
  ["Zstandard data", "\x28\xb5\x2f\xfd", (v) => (v.le.u8(4) & 8 ? undefined : "")],
  ["7-Zip archive", "7z\xbc\xaf\x27\x1c", () => ""],
  ["RAR archive", "Rar!\x1a\x07", () => ""],
  ["Windows cabinet", "MSCF\0\0\0\0", () => ""],
  [
    "TAR archive",
    "ustar",
    (v) =>
      /^ustar(?:\0\d\d|  \0)/.test(v.slice(0, 8)) && plausibleName(v.source.slice(v.from - 257, 1))
        ? JSON.stringify(textAt(v.source.slice(v.from - 257, 100), 0, 80))
        : undefined,
    -257,
  ],
  ["CPIO archive", "070701", (v) => (/^0707010{0,8}[0-9A-Fa-f]{40}/.test(v.slice(0, 64)) ? "" : undefined)],
  [
    "ELF program",
    "\x7fELF",
    (v) =>
      [1, 2].includes(v.le.u8(4)) && [1, 2].includes(v.le.u8(5)) && v.le.u8(6) === 1
        ? `${v.le.u8(4) * 32}-bit ${MACHINES[v.le.u8(5) === 2 ? v.be.u16(18) : v.le.u16(18)] ?? "for another processor"}`
        : undefined,
  ],
  [
    "Windows program",
    "MZ",
    (v) => {
      const header = v.source.slice(v.from + v.le.u32(60), 6);
      return v.le.u32(60) >= 64 &&
        v.le.u32(60) < 0x1000 &&
        header.subarray(0, 4).toString("latin1") === "PE\0\0"
        ? (PE_MACHINES[numbersIn(header).u16(4)] ?? "")
        : undefined;
    },
  ],
  [
    "Mach-O program",
    "\xcf\xfa\xed\xfe",
    (v) => (v.le.u32(12) >= 1 && v.le.u32(12) <= 12 && v.le.u32(16) < 10_000 ? "64-bit" : undefined),
  ],
  [
    "Mach-O program",
    "\xce\xfa\xed\xfe",
    (v) => (v.le.u32(12) >= 1 && v.le.u32(12) <= 12 && v.le.u32(16) < 10_000 ? "32-bit" : undefined),
  ],
  [
    "Java class",
    "\xca\xfe\xba\xbe",
    (v) =>
      v.be.u16(6) >= 45 && v.be.u16(6) < 80 && v.be.u16(4) < 4 ? `Java ${v.be.u16(6) - 44}` : undefined,
  ],
  ["Android DEX code", "dex\n0", (v) => (/^dex\n0\d\d\0/.test(v.slice(0, 8)) ? "" : undefined)],
  ["WebAssembly", "\0asm\x01\0\0\0", () => ""],
  ["Lua bytecode", "\x1bLua", (v) => (v.le.u8(4) >= 0x51 && v.le.u8(4) <= 0x54 ? "" : undefined)],
  ["SquashFS file system", "hsqs", (v) => (v.le.u16(28) === 4 ? "" : undefined)],
  ["SquashFS file system", "sqsh", (v) => (v.be.u16(28) === 4 || v.be.u16(28) === 3 ? "" : undefined)],
  [
    "CramFS file system",
    "\x45\x3d\xcd\x28",
    (v) => (v.slice(16, 16) === "Compressed ROMFS" ? "" : undefined),
  ],
  [
    "U-Boot image",
    "\x27\x05\x19\x56",
    (v) =>
      plausibleName(Buffer.from(textAt(v.bytes, 32, 32, "latin1") || "\0", "latin1"))
        ? JSON.stringify(textAt(v.bytes, 32, 32, "latin1"))
        : undefined,
  ],
  ["Device tree", "\xd0\x0d\xfe\xed", (v) => (v.be.u32(20) >= 16 && v.be.u32(20) <= 20 ? "" : undefined)],
  ["UBI image", "UBI#\x01", () => ""],
  ["Android boot image", "ANDROID!", () => ""],
  ["Encrypted Linux disk (LUKS)", "LUKS\xba\xbe", () => ""],
  ["SQLite database", "SQLite format 3\0", () => ""],
  ["Old Office document (OLE)", "\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1", () => ""],
  ["RTF document", "{\\rtf1", () => ""],
  ["Network capture", "\xd4\xc3\xb2\xa1", (v) => (v.le.u16(4) === 2 ? "" : undefined)],
  ["Ogg sound", "OggS\0\x02", () => ""],
  ["FLAC sound", "fLaC\0\0\0\x22", () => ""],
  [
    "MP3 tags",
    "ID3",
    (v) => (/^ID3[\x02-\x04]\0[\0\x40\x80\xc0][\0-\x7f]{4}[A-Z\0]/.test(v.slice(0, 11)) ? "" : undefined),
  ],
  [
    "MP4 video",
    "ftyp",
    (v) =>
      /^ftyp[a-zA-Z0-9]{3}[a-zA-Z0-9 ]/.test(v.slice(0, 8)) &&
      numbersIn(v.source.slice(v.from - 4, 4), false).u32(0) < 256
        ? ""
        : undefined,
    -4,
  ],
  ["PEM block", "-----BEGIN ", (v) => v.slice(11, 48).match(/^([A-Z0-9 ]{3,40})-----/)?.[1]],
  [
    "Certificate",
    "\x30\x82",
    (v) => (v.be.u16(4) === 0x3082 && v.be.u16(8) >> 8 === 0xa0 ? certificate(v) : undefined),
  ],
  [
    "Private key (DER)",
    "\x30\x82",
    (v) =>
      /^\x30\x82[\s\S]{2}\x02\x01\0(?:\x02\x82|\x30\x0d\x06\x09\x2a\x86\x48\x86\xf7)/.test(v.slice(0, 20))
        ? ""
        : undefined,
  ],
  ["OpenSSL encrypted data", "Salted__", () => ""],
  ["UPX packer mark", "UPX!", () => ""],
  ["zlib data", "\x78\x9c", zlibStream],
  ["zlib data", "\x78\xda", zlibStream],
  ["zlib data", "\x78\x01", zlibStream],
];
const findStarts = finder(HIDDEN.map(([, magic]) => magic));
export const LONGEST_START = 16;

/**
 * Finds signatures in one piece of a file. `from` is the offset of the piece. Calls `found({
 * name, at, detail })`. `tries` is shared by all pieces.
 */
export function findHidden(source, bytes, from, end, tries, found) {
  findStarts(bytes, end, (n, i) => {
    const [name, , check, shift = 0] = HIDDEN[n];
    const own = source.slice(from + i, 64);
    const detail = check({
      source,
      tries,
      from: from + i,
      bytes: own,
      slice: (start, size) => own.toString("latin1", start, start + size),
      le: numbersIn(own),
      be: numbersIn(own, false),
    });
    if (detail !== undefined) found({ name, at: from + i + shift, detail });
  });
}

/** One line for each kind of embedded file. */
export function hiddenLines(found, most = 12) {
  const groups = new Map();
  for (const hit of found) {
    if (!groups.has(hit.name)) groups.set(hit.name, []);
    groups.get(hit.name).push(hit);
  }
  return [...groups].map(
    ([name, hits]) =>
      `${name}: ${hits
        .slice(0, most)
        .map(({ at: offset, detail }) => `0x${offset.toString(16)}${detail ? ` ${detail}` : ""}`)
        .join(", ")}${hits.length > most ? ` … ${count(hits.length)} in all` : ""}`,
  );
}
