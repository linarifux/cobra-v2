import React, { useState, useEffect, useRef } from 'react';
import { useDispatch } from 'react-redux';
import {
  Building2,
  User as UserIcon,
  Mail,
  Phone,
  MapPin,
  Upload,
  Edit3,
  Loader2,
  Tag,
  Plus,
  Check,
  X,
  Pencil,
  Copy,
  Camera,
  Briefcase,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  uploadDivisionLogo,
  updateDivision,
} from '../../store/slices/divisionSlice';

export default function DivisionHeader({ division, formatAddress }) {
  const dispatch = useDispatch();
  const [isUploading, setIsUploading] = useState(false);
  const [copiedField, setCopiedField] = useState(null);
  const fileInputRef = useRef(null);

  // Inline Tag Name state
  const [isEditingTag, setIsEditingTag] = useState(false);
  const [tagInput, setTagInput] = useState(division?.tagName || '');
  const [isSavingTag, setIsSavingTag] = useState(false);

  useEffect(() => {
    setTagInput(division?.tagName || '');
    setIsEditingTag(false);
  }, [division?._id, division?.tagName]);

  if (!division) return null;

  const handleCopy = async (field, value, label) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(String(value));
      setCopiedField(field);
      toast.success(`${label} copied to clipboard.`);
      setTimeout(() => setCopiedField(null), 1600);
    } catch {
      toast.error(`Unable to copy ${label.toLowerCase()}.`);
    }
  };

  // Handle the file selection and upload process
  const handleLogoUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      return toast.error('Invalid file type. Please upload an image.');
    }
    if (file.size > 2 * 1024 * 1024) {
      return toast.error('File is too large. Maximum size is 2MB.');
    }

    setIsUploading(true);

    try {
      await dispatch(uploadDivisionLogo({ id: division._id, file })).unwrap();
      toast.success('Division logo updated successfully.');
    } catch (error) {
      console.error('Logo upload failed:', error);
      toast.error(error || 'Failed to upload logo.');
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const triggerFileInput = () => {
    if (fileInputRef.current && !isUploading) {
      fileInputRef.current.click();
    }
  };

  // Save Division Tag Name to DB via updateDivision
  const handleSaveTag = async (e) => {
    e.preventDefault();
    const cleanedTag = tagInput.trim();

    if (!cleanedTag) {
      return toast.warning('Please enter a tag name.');
    }

    setIsSavingTag(true);
    try {
      await dispatch(
        updateDivision({
          id: division._id,
          divisionData: { tagName: cleanedTag },
        }),
      ).unwrap();

      toast.success(`Division tag saved: ${cleanedTag}`);
      setIsEditingTag(false);
    } catch (error) {
      console.error('Tag update failed:', error);
      toast.error(
        typeof error === 'string' ? error : 'Failed to save division tag.',
      );
    } finally {
      setIsSavingTag(false);
    }
  };

  const handleCancelTagEdit = () => {
    setTagInput(division.tagName || '');
    setIsEditingTag(false);
  };

  const hasLogo = Boolean(division.divisionLogo);
  const hasTag = Boolean(division.tagName?.trim());
  const divisionCode = division.divisionCode || division.code || 'N/A';
  const parentBrand = division.customer?.customerName || null;
  const formattedAddress = formatAddress(division.address);
  const hasAddress = formattedAddress && formattedAddress !== 'No address provided';

  return (
    <div className="bg-gradient-to-b from-slate-950 via-slate-950 to-slate-900 text-white p-6 rounded-[2rem] shadow-[0_20px_50px_rgba(2,6,23,0.35)] border border-white/10 transition-all duration-300 relative overflow-hidden flex flex-col gap-5">
      {/* Ambient Accent Glows */}
      <div className="absolute -top-16 left-1/2 w-72 h-72 bg-brand-gold/15 rounded-full blur-[90px] pointer-events-none -translate-x-1/2" />
      <div className="absolute -bottom-24 -right-16 w-56 h-56 bg-indigo-500/10 rounded-full blur-[80px] pointer-events-none" />

      {/* Hidden File Input */}
      <input
        type="file"
        accept="image/png, image/jpeg, image/webp"
        className="hidden"
        ref={fileInputRef}
        onChange={handleLogoUpload}
      />

      {/* --- Top Section: Logo & Identity --- */}
      <div className="relative z-10 flex flex-col items-center gap-4 border-b border-white/10 pb-5">
        {/* Interactive Logo Container */}
        <div className="relative group">
          <div
            className="relative w-28 h-28 sm:w-32 sm:h-32 rounded-[1.75rem] bg-white ring-4 ring-white/10 border border-brand-gold/30 flex items-center justify-center shrink-0 shadow-[0_12px_35px_rgba(0,0,0,0.55)] overflow-hidden cursor-pointer transition-transform duration-300 group-hover:scale-[1.02]"
            onClick={triggerFileInput}
            title={hasLogo ? 'Change Logo' : 'Upload Logo'}
          >
            {isUploading ? (
              <div className="flex flex-col items-center gap-2">
                <Loader2 size={26} className="animate-spin text-brand-gold" />
                <span className="text-[9px] font-black uppercase tracking-widest text-slate-400">
                  Uploading
                </span>
              </div>
            ) : hasLogo ? (
              <img
                src={division.divisionLogo}
                alt={`${division.divisionName} Logo`}
                className="w-full h-full object-contain p-3.5"
              />
            ) : (
              <div className="flex flex-col items-center gap-1.5 opacity-45">
                <Building2
                  size={34}
                  className="text-slate-400"
                  strokeWidth={1.5}
                />
                <span className="text-[9px] font-black uppercase tracking-widest text-slate-400">
                  No Logo
                </span>
              </div>
            )}

            {/* Hover Overlay */}
            {!isUploading && (
              <div className="absolute inset-0 bg-slate-950/80 backdrop-blur-xs opacity-0 group-hover:opacity-100 transition-all duration-200 flex flex-col items-center justify-center gap-1.5">
                <div className="bg-brand-gold/20 border border-brand-gold/30 p-2 rounded-full">
                  {hasLogo ? (
                    <Edit3 size={16} className="text-brand-gold" />
                  ) : (
                    <Upload size={16} className="text-white" />
                  )}
                </div>
                <span className="text-[9px] font-black uppercase tracking-widest text-brand-gold">
                  {hasLogo ? 'Update Logo' : 'Upload Logo'}
                </span>
              </div>
            )}
          </div>

          {/* Persistent Touch-Friendly Camera Badge */}
          {!isUploading && (
            <button
              type="button"
              onClick={triggerFileInput}
              title={hasLogo ? 'Change Logo' : 'Upload Logo'}
              className="absolute -bottom-1.5 -right-1.5 w-8 h-8 rounded-xl bg-slate-900 border border-brand-gold/40 text-brand-gold flex items-center justify-center shadow-lg hover:bg-brand-gold hover:text-slate-950 transition-all active:scale-95"
            >
              <Camera size={14} />
            </button>
          )}
        </div>

        {/* Text Identity */}
        <div className="flex flex-col items-center text-center w-full px-1">
          <span className="text-[10px] font-black uppercase tracking-[0.2em] text-brand-gold/90 mb-1">
            Operational Identity
          </span>

          <h1
            className="font-black text-2xl sm:text-[1.7rem] leading-tight tracking-tight text-white w-full break-words"
            title={division.divisionName}
          >
            {division.divisionName}
          </h1>

          {parentBrand && (
            <div className="inline-flex items-center gap-1.5 mt-1.5 text-[11px] font-semibold text-slate-400">
              <Briefcase size={11} className="text-brand-gold/70 shrink-0" />
              <span className="truncate max-w-[230px]" title={parentBrand}>
                {parentBrand}
              </span>
            </div>
          )}

          {/* Status & Copyable Division Code Pills */}
          <div className="flex flex-wrap items-center justify-center gap-2 mt-3.5">
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-widest border ${
                division.status === 'Active'
                  ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/25'
                  : 'bg-slate-500/15 text-slate-400 border-slate-500/25'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  division.status === 'Active'
                    ? 'bg-emerald-400 animate-pulse'
                    : 'bg-slate-400'
                }`}
              />
              {division.status || 'Active'}
            </span>

            <button
              type="button"
              onClick={() => handleCopy('code', divisionCode, 'Division ID')}
              title="Click to copy Division ID"
              className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 hover:text-white font-mono font-semibold px-2.5 py-1 bg-white/5 hover:bg-white/10 rounded-lg border border-white/10 transition-colors"
            >
              <span>ID: {divisionCode}</span>
              {copiedField === 'code' ? (
                <Check size={11} className="text-emerald-400" />
              ) : (
                <Copy size={11} className="text-slate-500" />
              )}
            </button>
          </div>
        </div>
      </div>

      {/* --- Dedicated Division Tag Card --- */}
      <div className="relative z-10 bg-white/[0.04] border border-white/10 rounded-2xl p-3.5 transition-all">
        <div className="flex items-center justify-between gap-2 mb-2.5">
          <div className="flex items-center gap-1.5">
            <Tag size={12} className="text-brand-gold" />
            <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">
              Division Tag
            </span>
          </div>
          {hasTag && !isEditingTag && (
            <button
              type="button"
              onClick={() => setIsEditingTag(true)}
              className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider text-slate-400 hover:text-brand-gold transition-colors"
            >
              <Pencil size={10} /> Edit
            </button>
          )}
        </div>

        {isEditingTag ? (
          <form onSubmit={handleSaveTag} className="space-y-2">
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                autoFocus
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') handleCancelTagEdit();
                }}
                disabled={isSavingTag}
                placeholder="e.g. GTW-CORP"
                className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-slate-900/90 border border-brand-gold/50 text-white placeholder:text-slate-500 text-xs font-bold outline-none focus:ring-2 focus:ring-brand-gold/30"
              />
              <button
                type="submit"
                disabled={isSavingTag}
                title="Save Tag"
                className="p-2 rounded-xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-400 hover:bg-emerald-500/30 transition-colors disabled:opacity-50 shrink-0"
              >
                {isSavingTag ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Check size={14} />
                )}
              </button>
              <button
                type="button"
                onClick={handleCancelTagEdit}
                disabled={isSavingTag}
                title="Cancel"
                className="p-2 rounded-xl bg-white/5 border border-white/10 text-slate-400 hover:text-white hover:bg-white/10 transition-colors disabled:opacity-50 shrink-0"
              >
                <X size={14} />
              </button>
            </div>
            <p className="text-[10px] text-slate-500 font-medium px-0.5">
              Press <span className="text-slate-300 font-bold">Enter</span> to
              save & sync with ShipStation, or{' '}
              <span className="text-slate-300 font-bold">Esc</span> to cancel.
            </p>
          </form>
        ) : hasTag ? (
          <button
            type="button"
            onClick={() => setIsEditingTag(true)}
            title="Click to edit division tag"
            className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-brand-gold/10 hover:bg-brand-gold/15 border border-brand-gold/30 transition-all group text-left"
          >
            <span className="text-xs font-black tracking-wide text-brand-gold truncate">
              {division.tagName}
            </span>
            <span className="text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md bg-brand-gold/20 text-brand-gold shrink-0">
              Synced
            </span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setIsEditingTag(true)}
            className="w-full flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border border-dashed border-white/20 bg-white/[0.02] text-slate-300 hover:text-brand-gold hover:border-brand-gold/50 hover:bg-brand-gold/10 text-[11px] font-black uppercase tracking-widest transition-all active:scale-[0.99]"
          >
            <Plus size={13} /> Add Division Tag
          </button>
        )}
      </div>

      {/* --- Contact & Location Micro-Cards --- */}
      <div className="relative z-10 space-y-2.5 text-xs">
        {/* Primary Contact */}
        <div className="flex items-center gap-3 min-w-0 bg-white/[0.04] p-3 rounded-2xl border border-white/[0.06] hover:bg-white/[0.07] transition-colors">
          <div className="w-8 h-8 rounded-xl bg-brand-gold/10 border border-brand-gold/20 flex items-center justify-center shrink-0">
            <UserIcon size={14} className="text-brand-gold" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[9px] font-black uppercase tracking-widest text-slate-500">
              Primary Contact
            </p>
            <p
              className={`truncate font-semibold mt-0.5 ${
                division.contactName
                  ? 'text-slate-100'
                  : 'text-slate-500 italic'
              }`}
              title={division.contactName || 'No contact specified'}
            >
              {division.contactName || 'No contact specified'}
            </p>
          </div>
        </div>

        {/* Email */}
        <div className="flex items-center gap-3 min-w-0 bg-white/[0.04] p-3 rounded-2xl border border-white/[0.06] hover:bg-white/[0.07] transition-colors group">
          <div className="w-8 h-8 rounded-xl bg-brand-gold/10 border border-brand-gold/20 flex items-center justify-center shrink-0">
            <Mail size={14} className="text-brand-gold" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[9px] font-black uppercase tracking-widest text-slate-500">
              Email Address
            </p>
            {division.contactEmail ? (
              <a
                href={`mailto:${division.contactEmail}`}
                className="block truncate font-semibold text-slate-100 hover:text-brand-gold transition-colors mt-0.5"
                title={division.contactEmail}
              >
                {division.contactEmail}
              </a>
            ) : (
              <p className="text-slate-500 italic font-semibold mt-0.5">
                No email provided
              </p>
            )}
          </div>
          {division.contactEmail && (
            <button
              type="button"
              onClick={() =>
                handleCopy('email', division.contactEmail, 'Email')
              }
              title="Copy email"
              className="p-1.5 rounded-lg text-slate-500 hover:text-white hover:bg-white/10 transition-colors shrink-0"
            >
              {copiedField === 'email' ? (
                <Check size={13} className="text-emerald-400" />
              ) : (
                <Copy size={13} />
              )}
            </button>
          )}
        </div>

        {/* Phone */}
        <div className="flex items-center gap-3 min-w-0 bg-white/[0.04] p-3 rounded-2xl border border-white/[0.06] hover:bg-white/[0.07] transition-colors group">
          <div className="w-8 h-8 rounded-xl bg-brand-gold/10 border border-brand-gold/20 flex items-center justify-center shrink-0">
            <Phone size={14} className="text-brand-gold" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[9px] font-black uppercase tracking-widest text-slate-500">
              Phone Number
            </p>
            {division.contactNumber ? (
              <a
                href={`tel:${division.contactNumber}`}
                className="block truncate font-semibold text-slate-100 hover:text-brand-gold transition-colors mt-0.5"
                title={division.contactNumber}
              >
                {division.contactNumber}
              </a>
            ) : (
              <p className="text-slate-500 italic font-semibold mt-0.5">
                No phone provided
              </p>
            )}
          </div>
          {division.contactNumber && (
            <button
              type="button"
              onClick={() =>
                handleCopy('phone', division.contactNumber, 'Phone number')
              }
              title="Copy phone number"
              className="p-1.5 rounded-lg text-slate-500 hover:text-white hover:bg-white/10 transition-colors shrink-0"
            >
              {copiedField === 'phone' ? (
                <Check size={13} className="text-emerald-400" />
              ) : (
                <Copy size={13} />
              )}
            </button>
          )}
        </div>

        {/* Location */}
        <div className="flex items-start gap-3 min-w-0 bg-white/[0.04] p-3 rounded-2xl border border-white/[0.06] hover:bg-white/[0.07] transition-colors">
          <div className="w-8 h-8 rounded-xl bg-brand-gold/10 border border-brand-gold/20 flex items-center justify-center shrink-0 mt-0.5">
            <MapPin size={14} className="text-brand-gold" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[9px] font-black uppercase tracking-widest text-slate-500">
              Facility Address
            </p>
            <p
              className={`break-words font-semibold leading-relaxed mt-0.5 ${
                hasAddress ? 'text-slate-100' : 'text-slate-500 italic'
              }`}
            >
              {formattedAddress}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}