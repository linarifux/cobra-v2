import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useDispatch } from 'react-redux';
import {
  X,
  Loader2,
  UploadCloud,
  MapPin,
  Tag,
  Layers,
  DollarSign,
  Ruler,
  Package,
  Image as ImageIcon,
  ArrowLeftRight,
} from 'lucide-react';
import { uploadImageToS3 } from '../../store/slices/uploadSlice';
import { motion, AnimatePresence } from 'framer-motion';
import { toast } from 'sonner';

const INITIAL_FORM_STATE = {
  productCode: '',
  corporateSku: '',
  transferSku: '',
  transferConversion: 1,
  description: '',
  description2: '',
  hssCode: '',
  division: '',
  category1: '',
  category2: '',
  category3: '',
  typePiece: '',
  locations: [],
  admin: false,
  offWeb: false,
  status: 'Active',
  price: 0,
  price2: 0,
  weight: 0,
  length: 0,
  width: 0,
  height: 0,
  min: 0,
  max: 0,
  lowPoint: 0,
  lowPoint2: 0,
  openOrders: 0,
  available: 0,
  qtyLastReceived: 0,
  dateLastReceived: '',
  productImage: '',
  customer: '',
};

// --- Universal Path-Style Sanitizer ---
const sanitizeS3Url = (url) => {
  if (!url) return '';
  try {
    const urlObj = new URL(url);
    const hostParts = urlObj.hostname.split('.s3.');
    if (hostParts.length === 2 && hostParts[0].includes('.')) {
      const bucketName = hostParts[0];
      return `https://s3.amazonaws.com/${bucketName}${urlObj.pathname}`;
    }
  } catch {
    return url;
  }
  return url;
};

// --- ERROR TRANSLATOR ---
const formatErrorMessage = (err) => {
  const errorString = typeof err === 'string' ? err : err?.message || '';
  if (errorString.includes('E11000') || errorString.includes('duplicate key')) {
    return 'This Product Code already exists. Please choose a unique code.';
  }
  if (errorString.includes('validation failed')) {
    return 'Please check your inputs and try again.';
  }
  return errorString || 'An unexpected server error occurred.';
};

export default function InventoryFormPanel({
  itemToEdit,
  apiCustomers = [],
  apiDivisions = [],
  apiCategories = [],
  apiLocations = [],
  apiTypePieces = [],
  onSubmit,
  onClose,
}) {
  const dispatch = useDispatch();
  const [formData, setFormData] = useState(INITIAL_FORM_STATE);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isUploadingImage, setIsUploadingImage] = useState(false);
  const [isImageLoading, setIsImageLoading] = useState(false);

  const [locSearchTerm, setLocSearchTerm] = useState('');
  const [isLocDropdownOpen, setIsLocDropdownOpen] = useState(false);

  const isEditMode = Boolean(itemToEdit);

  // --- BACKGROUND SCROLL LOCK ---
  useEffect(() => {
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = 'unset';
    };
  }, []);

  useEffect(() => {
    if (isEditMode) {
      const mappedLocations = itemToEdit.locations?.map((l) => l._id || l) || [];

      if (mappedLocations.length === 0 && itemToEdit.locationString) {
        const legacyNames = itemToEdit.locationString
          .split(',')
          .map((s) => s.trim());
        const matchedIds = apiLocations
          .filter((loc) => legacyNames.includes(loc.designation))
          .map((loc) => loc._id);
        mappedLocations.push(...matchedIds);
      }

      setFormData({
        productCode: itemToEdit.productCode || '',
        corporateSku: itemToEdit.corporateSku || '',
        transferSku: itemToEdit.transferSku || '',
        transferConversion: itemToEdit.transferConversion ?? 1,
        description: itemToEdit.description || itemToEdit.itemName || '',
        description2: itemToEdit.description2 || '',
        hssCode: itemToEdit.hssCode || '',
        division: itemToEdit.division?._id || itemToEdit.division || '',
        category1: itemToEdit.category1?._id || itemToEdit.category1 || '',
        category2: itemToEdit.category2?._id || itemToEdit.category2 || '',
        category3: itemToEdit.category3?._id || itemToEdit.category3 || '',
        typePiece: itemToEdit.typePiece || '',
        locations: mappedLocations,
        admin: itemToEdit.admin || false,
        offWeb: itemToEdit.offWeb || false,
        status: itemToEdit.status || 'Active',
        price: itemToEdit.price || 0,
        price2: itemToEdit.price2 || 0,
        weight: itemToEdit.weight || 0,
        length: itemToEdit.length ?? 0,
        width: itemToEdit.width ?? 0,
        height: itemToEdit.height ?? 0,
        min: itemToEdit.min || 0,
        max: itemToEdit.max || 0,
        lowPoint: itemToEdit.lowPoint || 0,
        lowPoint2: itemToEdit.lowPoint2 || 0,
        openOrders: itemToEdit.openOrders || 0,
        available: itemToEdit.available || 0,
        qtyLastReceived: itemToEdit.qtyLastReceived || 0,
        dateLastReceived: itemToEdit.dateLastReceived
          ? new Date(itemToEdit.dateLastReceived).toISOString().split('T')[0]
          : '',
        productImage: sanitizeS3Url(itemToEdit.productImage) || '',
        customer: itemToEdit.customer?._id || itemToEdit.customer || '',
      });
    } else {
      setFormData({
        ...INITIAL_FORM_STATE,
        customer: apiCustomers[0]?._id || '',
      });
    }
  }, [
    itemToEdit,
    apiCustomers,
    apiDivisions,
    apiCategories,
    apiLocations,
    isEditMode,
  ]);

  // --- CASCADING DROPDOWNS ---
  const availableTypePieces = useMemo(() => {
    if (!formData.customer) return [];
    return apiTypePieces.filter(
      (tp) => (tp.customer?._id || tp.customer) === formData.customer,
    );
  }, [apiTypePieces, formData.customer]);

  const availableDivisions = useMemo(() => {
    if (!formData.customer) return [];
    return apiDivisions.filter(
      (div) => (div.customer?._id || div.customer) === formData.customer,
    );
  }, [apiDivisions, formData.customer]);

  const availableCategories = useMemo(() => {
    if (!formData.division) return [];
    return apiCategories.filter(
      (cat) => (cat.division?._id || cat.division) === formData.division,
    );
  }, [apiCategories, formData.division]);

  const availableCat1 = useMemo(
    () => availableCategories.filter((cat) => !cat.parentCategory),
    [availableCategories],
  );

  const availableCat2 = useMemo(() => {
    if (!formData.category1) return [];
    return availableCategories.filter(
      (cat) =>
        (cat.parentCategory?._id || cat.parentCategory) === formData.category1,
    );
  }, [availableCategories, formData.category1]);

  const availableCat3 = useMemo(() => {
    if (!formData.category2) return [];
    return availableCategories.filter(
      (cat) =>
        (cat.parentCategory?._id || cat.parentCategory) === formData.category2,
    );
  }, [availableCategories, formData.category2]);

  const availableFilteredLocations = useMemo(() => {
    if (!locSearchTerm) return apiLocations;
    return apiLocations.filter(
      (loc) =>
        loc.designation.toLowerCase().includes(locSearchTerm.toLowerCase()) ||
        loc.storageCategory
          ?.toLowerCase()
          .includes(locSearchTerm.toLowerCase()),
    );
  }, [apiLocations, locSearchTerm]);

  // --- HANDLERS ---
  const handleAddLocation = (locId) => {
    if (!formData.locations.includes(locId)) {
      setFormData((prev) => ({
        ...prev,
        locations: [...prev.locations, locId],
      }));
    }
    setLocSearchTerm('');
    setIsLocDropdownOpen(false);
  };

  const handleRemoveLocation = (locId) => {
    setFormData((prev) => ({
      ...prev,
      locations: prev.locations.filter((id) => id !== locId),
    }));
  };

  const handleImageUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    if (file.size > 5 * 1024 * 1024) {
      return toast.warning('File Too Large', {
        description: 'Please select an image under 5MB.',
      });
    }

    setIsUploadingImage(true);

    try {
      let finalImageUrl = await dispatch(uploadImageToS3(file)).unwrap();
      finalImageUrl = sanitizeS3Url(finalImageUrl);
      setFormData((prev) => ({ ...prev, productImage: finalImageUrl }));
      setIsImageLoading(true);
    } catch (err) {
      toast.error('Upload Failed', {
        description: err || 'Failed to upload image to S3. Please try again.',
      });
    } finally {
      setIsUploadingImage(false);
    }
  };

  const removeImage = () => {
    setFormData((prev) => ({ ...prev, productImage: '' }));
    setIsImageLoading(false);
  };

  // Convert separate lbs/oz inputs into total ounces with auto-rollover & decimal logic
  const handleWeightChange = (type, value) => {
    const numVal = value === '' ? '' : parseFloat(value);
    const currentLbs = Math.floor((Number(formData.weight) || 0) / 16);
    const currentOz = Number(((Number(formData.weight) || 0) % 16).toFixed(2));

    let newTotal = 0;
    if (type === 'lbs') {
      newTotal = (numVal === '' ? 0 : numVal * 16) + currentOz;
    } else {
      newTotal = currentLbs * 16 + (numVal === '' ? 0 : numVal);
    }

    if (newTotal < 0) newTotal = 0;
    newTotal = Math.round(newTotal * 100) / 100;

    setFormData((prev) => ({ ...prev, weight: newTotal }));
  };

const handleSubmit = async (e) => {
    e.preventDefault();
    if (!formData.productCode || !formData.description || !formData.customer) {
      return toast.warning('Missing Fields', {
        description: 'Product Code, Description, and Customer are required.',
      });
    }

    setIsSubmitting(true);

    const legacyLocationString = formData.locations
      .map((locId) => apiLocations.find((l) => l._id === locId)?.designation)
      .filter(Boolean)
      .join(', ');

    // Omit read-only fields so empty date strings or stale counters never break updates
    const {
      openOrders,
      qtyLastReceived,
      dateLastReceived,
      ...editableFields
    } = formData;

    const parsedConversion = parseFloat(formData.transferConversion);
    const safeConversion =
      Number.isFinite(parsedConversion) && parsedConversion > 0
        ? parsedConversion
        : 1;

    const payload = {
      ...editableFields,
      productCode: String(formData.productCode || '').trim(),
      corporateSku: String(formData.corporateSku || '').trim(),
      transferSku: String(formData.transferSku || '').trim(),
      transferConversion: safeConversion,
      sku: String(formData.productCode || '').trim(),
      itemName: String(formData.description || '').trim(),
      price: Math.max(0, Number(formData.price) || 0),
      price2: Math.max(0, Number(formData.price2) || 0),
      weight: Math.max(0, Number(formData.weight) || 0),
      length: Math.max(0, Number(formData.length) || 0),
      width: Math.max(0, Number(formData.width) || 0),
      height: Math.max(0, Number(formData.height) || 0),
      min: Number(formData.min) || 0,
      max: Number(formData.max) || 0,
      lowPoint: Number(formData.lowPoint) || 0,
      lowPoint2: Number(formData.lowPoint2) || 0,
      available: Number(formData.available) || 0,
      division: formData.division || null,
      category1: formData.category1 || null,
      category2: formData.category2 || null,
      category3: formData.category3 || null,
      locations: formData.locations,
      locationString: legacyLocationString,
    };

    try {
      const actionPromise = onSubmit(payload, isEditMode, itemToEdit?._id);

      toast.promise(actionPromise, {
        loading: isEditMode
          ? 'Updating inventory asset...'
          : 'Provisioning new asset...',
        success: `Asset successfully ${isEditMode ? 'updated' : 'created'}.`,
        error: (err) => formatErrorMessage(err),
      });

      await actionPromise;
    } catch {
      // Handled by toast
    } finally {
      setIsSubmitting(false);
    }
  };

  if (typeof document === 'undefined') return null;

  const lbs = Math.floor((Number(formData.weight) || 0) / 16);
  const oz = Number(((Number(formData.weight) || 0) % 16).toFixed(2));

  const labelClass =
    'text-[10px] font-black uppercase tracking-widest text-slate-400 mb-1.5 block';
  const inputClass =
    'w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm font-semibold text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-brand-gold focus:ring-2 focus:ring-brand-gold/20 transition-all disabled:opacity-60';
  const readOnlyClass =
    'w-full bg-slate-100/80 border border-slate-200/80 rounded-xl px-3.5 py-2.5 text-sm font-semibold text-slate-500 cursor-not-allowed';

  const modalContent = (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center p-3 sm:p-6 bg-slate-950/60 backdrop-blur-sm">
      <motion.form
        onSubmit={handleSubmit}
        initial={{ opacity: 0, scale: 0.96, y: 16 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 16 }}
        transition={{ duration: 0.2, ease: 'easeOut' }}
        className="relative w-full max-w-5xl flex flex-col bg-slate-50 rounded-3xl shadow-2xl border border-white/60 overflow-hidden max-h-[92vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* HEADER */}
        <div className="shrink-0 flex flex-wrap justify-between items-center gap-4 px-6 sm:px-8 py-5 border-b border-slate-200/80 bg-white">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-5 min-w-0">
            <div>
              <span className="text-[10px] font-black uppercase tracking-widest text-brand-gold">
                {isEditMode ? 'Edit Asset' : 'New Asset'}
              </span>
              <h3 className="text-xl font-black text-slate-900 tracking-tight leading-tight">
                {isEditMode
                  ? formData.productCode || 'Inventory Item'
                  : 'Create Inventory Item'}
              </h3>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <select
                required
                value={formData.customer}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    customer: e.target.value,
                    division: '',
                    category1: '',
                    category2: '',
                    category3: '',
                    typePiece: '',
                  })
                }
                disabled={isSubmitting}
                className="bg-amber-50/70 border border-brand-gold/40 rounded-xl px-3.5 py-2 text-xs font-black text-slate-900 outline-none focus:ring-2 focus:ring-brand-gold/30 cursor-pointer"
              >
                <option value="" disabled>
                  Select Customer...
                </option>
                {apiCustomers.map((cust) => (
                  <option key={cust._id} value={cust._id}>
                    {cust.customerName}
                  </option>
                ))}
              </select>

              <select
                value={formData.division}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    division: e.target.value,
                    category1: '',
                    category2: '',
                    category3: '',
                  })
                }
                className="min-w-[160px] bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2 text-xs font-bold text-slate-700 outline-none focus:border-brand-gold focus:ring-2 focus:ring-brand-gold/20 disabled:opacity-50"
                disabled={
                  isSubmitting ||
                  !formData.customer ||
                  availableDivisions.length === 0
                }
              >
                <option value="">
                  {formData.customer
                    ? availableDivisions.length > 0
                      ? 'Select Division...'
                      : 'No divisions'
                    : 'Customer needed...'}
                </option>
                {availableDivisions.map((div) => (
                  <option key={div._id} value={div._id}>
                    {div.divisionName}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <button
            type="button"
            disabled={isSubmitting}
            onClick={onClose}
            className="p-2.5 bg-slate-100 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors disabled:opacity-50 shrink-0 cursor-pointer"
            aria-label="Close modal"
          >
            <X size={18} />
          </button>
        </div>

        {/* BODY */}
        <div className="flex-1 min-h-0 overflow-y-auto px-5 sm:px-8 py-6 custom-scrollbar space-y-5">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
            {/* LEFT COLUMN */}
            <div className="space-y-5">
              {/* Card: Identification & SKU Mapping */}
              <div className="bg-white border border-slate-200/80 rounded-2xl p-5 shadow-xs space-y-4">
                <h4 className="text-xs font-black uppercase tracking-widest text-slate-800 flex items-center gap-2 pb-3 border-b border-slate-100">
                  <Tag size={14} className="text-brand-gold" />
                  Identification &amp; SKU Mapping
                </h4>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className={labelClass}>
                      Product Code <span className="text-rose-500">*</span>
                    </label>
                    <input
                      required
                      type="text"
                      value={formData.productCode}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          productCode: e.target.value,
                        })
                      }
                      className={`${inputClass} font-mono`}
                      placeholder="e.g. SKU-1001"
                      disabled={isSubmitting}
                    />
                  </div>
                  <div>
                    <label className={labelClass}>Corporate SKU</label>
                    <input
                      type="text"
                      value={formData.corporateSku}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          corporateSku: e.target.value,
                        })
                      }
                      className={`${inputClass} font-mono`}
                      placeholder="Corporate SKU (optional)"
                      disabled={isSubmitting}
                    />
                  </div>
                </div>

                {/* Highlighted Transfer SKU & Conversion */}
                <div className="p-3.5 bg-indigo-50/50 border border-indigo-200/70 rounded-xl space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="sm:col-span-2">
                      <label className="text-[10px] font-black uppercase tracking-widest text-indigo-700 mb-1.5 flex items-center gap-1.5">
                        <ArrowLeftRight size={11} /> Transfer SKU
                      </label>
                      <input
                        type="text"
                        value={formData.transferSku}
                        onChange={(e) =>
                          setFormData({
                            ...formData,
                            transferSku: e.target.value,
                          })
                        }
                        className="w-full bg-white border border-indigo-200 rounded-xl px-3.5 py-2 text-sm font-mono font-semibold text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-all disabled:opacity-60"
                        placeholder="Optional transfer SKU"
                        disabled={isSubmitting}
                      />
                    </div>

                    <div>
                      <label className="text-[10px] font-black uppercase tracking-widest text-indigo-700 mb-1.5 block">
                        Conversion
                      </label>
                      <div className="flex items-center bg-white border border-indigo-200 rounded-xl focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-500/20 overflow-hidden transition-all">
                        <span className="text-sm font-black text-indigo-500 pl-3 select-none">
                          ÷
                        </span>
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={formData.transferConversion}
                          onChange={(e) =>
                            setFormData({
                              ...formData,
                              transferConversion: e.target.value,
                            })
                          }
                          className="w-full min-w-0 bg-transparent px-2 py-2 text-sm font-bold text-slate-900 outline-none text-center"
                          placeholder="1"
                          disabled={isSubmitting}
                        />
                      </div>
                    </div>
                  </div>
                  <p className="text-[10px] font-medium text-indigo-600/80">
                    Divides the order line item&apos;s total quantity by this value for transfers.
                  </p>
                </div>


                <div>
                  <label className={labelClass}>
                    Description <span className="text-rose-500">*</span>
                  </label>
                  <input
                    required
                    type="text"
                    value={formData.description}
                    onChange={(e) =>
                      setFormData({ ...formData, description: e.target.value })
                    }
                    className={inputClass}
                    placeholder="Primary item name / description"
                    disabled={isSubmitting}
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className={labelClass}>Description 2</label>
                    <input
                      type="text"
                      value={formData.description2}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          description2: e.target.value,
                        })
                      }
                      className={inputClass}
                      placeholder="Secondary detail"
                      disabled={isSubmitting}
                    />
                  </div>
                  <div>
                    <label className={labelClass}>HSS Code</label>
                    <input
                      type="text"
                      value={formData.hssCode}
                      onChange={(e) =>
                        setFormData({ ...formData, hssCode: e.target.value })
                      }
                      className={`${inputClass} font-mono`}
                      placeholder="Optional"
                      disabled={isSubmitting}
                    />
                  </div>
                </div>
              </div>

              {/* Card: Classification & Locations */}
              <div className="bg-white border border-slate-200/80 rounded-2xl p-5 shadow-xs space-y-4">
                <h4 className="text-xs font-black uppercase tracking-widest text-slate-800 flex items-center gap-2 pb-3 border-b border-slate-100">
                  <Layers size={14} className="text-brand-gold" />
                  Classification &amp; Locations
                </h4>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className={labelClass}>Category 1</label>
                    <select
                      value={formData.category1}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          category1: e.target.value,
                          category2: '',
                          category3: '',
                        })
                      }
                      className={inputClass}
                      disabled={
                        isSubmitting ||
                        !formData.division ||
                        availableCat1.length === 0
                      }
                    >
                      <option value="">
                        {formData.division ? 'Select...' : 'Division first'}
                      </option>
                      {availableCat1.map((cat) => (
                        <option key={cat._id} value={cat._id}>
                          {cat.categoryName}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className={labelClass}>Category 2</label>
                    <select
                      value={formData.category2}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          category2: e.target.value,
                          category3: '',
                        })
                      }
                      className={inputClass}
                      disabled={
                        isSubmitting ||
                        !formData.category1 ||
                        availableCat2.length === 0
                      }
                    >
                      <option value="">
                        {formData.category1 ? 'Select...' : 'Cat 1 first'}
                      </option>
                      {availableCat2.map((cat) => (
                        <option key={cat._id} value={cat._id}>
                          {cat.categoryName}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className={labelClass}>Category 3</label>
                    <select
                      value={formData.category3}
                      onChange={(e) =>
                        setFormData({ ...formData, category3: e.target.value })
                      }
                      className={inputClass}
                      disabled={
                        isSubmitting ||
                        !formData.category2 ||
                        availableCat3.length === 0
                      }
                    >
                      <option value="">
                        {formData.category2 ? 'Select...' : 'Cat 2 first'}
                      </option>
                      {availableCat3.map((cat) => (
                        <option key={cat._id} value={cat._id}>
                          {cat.categoryName}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className={labelClass}>Type Piece</label>
                  <select
                    value={formData.typePiece}
                    onChange={(e) =>
                      setFormData({ ...formData, typePiece: e.target.value })
                    }
                    className={inputClass}
                    disabled={isSubmitting || !formData.customer}
                  >
                    <option value="">
                      {formData.customer
                        ? 'Select type piece...'
                        : 'Select customer first...'}
                    </option>
                    {availableTypePieces.map((tp) => (
                      <option key={tp._id} value={tp.typePieceName}>
                        {tp.typePieceName}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Multi-Location Picker */}
                <div className="relative">
                  <label className={labelClass}>Warehouse Locations</label>
                  {formData.locations.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mb-2">
                      {formData.locations.map((locId) => {
                        const locObj = apiLocations.find((l) => l._id === locId);
                        return (
                          <span
                            key={locId}
                            className="bg-emerald-50/70 border border-emerald-200/80 text-emerald-900 px-2.5 py-1 rounded-lg flex items-center gap-1.5 text-[11px] font-bold"
                          >
                            <MapPin size={11} className="text-emerald-600" />
                            {locObj?.designation || locId}
                            <X
                              size={12}
                              className="cursor-pointer hover:text-rose-600 transition-colors ml-0.5"
                              onClick={() => handleRemoveLocation(locId)}
                            />
                          </span>
                        );
                      })}
                    </div>
                  )}
                  <input
                    type="text"
                    placeholder={
                      formData.locations.length === 0
                        ? 'Type to search locations (e.g. A-12)...'
                        : 'Add another location...'
                    }
                    value={locSearchTerm}
                    onChange={(e) => {
                      setLocSearchTerm(e.target.value);
                      setIsLocDropdownOpen(true);
                    }}
                    onFocus={() => setIsLocDropdownOpen(true)}
                    onBlur={() =>
                      setTimeout(() => setIsLocDropdownOpen(false), 200)
                    }
                    disabled={isSubmitting}
                    className={inputClass}
                  />
                  <AnimatePresence>
                    {isLocDropdownOpen && (
                      <motion.ul
                        initial={{ opacity: 0, y: -4 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -4 }}
                        className="absolute z-50 w-full mt-1.5 bg-white border border-slate-200 rounded-xl shadow-xl max-h-48 overflow-y-auto custom-scrollbar divide-y divide-slate-100"
                      >
                        {availableFilteredLocations.length > 0 ? (
                          availableFilteredLocations.map((loc) => (
                            <li
                              key={loc._id}
                              onClick={() => handleAddLocation(loc._id)}
                              className="px-3.5 py-2.5 hover:bg-amber-50 hover:text-slate-900 cursor-pointer transition-colors flex items-center justify-between"
                            >
                              <span className="text-xs font-black">
                                {loc.designation}
                              </span>
                              <span className="text-[10px] font-bold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-md">
                                {loc.storageCategory}
                              </span>
                            </li>
                          ))
                        ) : (
                          <li className="px-3.5 py-3 text-xs font-bold text-slate-400 text-center italic">
                            No matching locations
                          </li>
                        )}
                      </motion.ul>
                    )}
                  </AnimatePresence>
                </div>
              </div>
            </div>

            {/* RIGHT COLUMN */}
            <div className="space-y-5">
              {/* Card: Status, Pricing & Visibility */}
              <div className="bg-white border border-slate-200/80 rounded-2xl p-5 shadow-xs space-y-4">
                <h4 className="text-xs font-black uppercase tracking-widest text-slate-800 flex items-center gap-2 pb-3 border-b border-slate-100">
                  <DollarSign size={14} className="text-brand-gold" />
                  Status &amp; Pricing
                </h4>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <div>
                    <label className={labelClass}>Status</label>
                    <select
                      value={formData.status}
                      onChange={(e) =>
                        setFormData({ ...formData, status: e.target.value })
                      }
                      className={inputClass}
                      disabled={isSubmitting}
                    >
                      <option value="Active">Active</option>
                      <option value="Inactive">Inactive</option>
                      <option value="Discontinued">Discontinued</option>
                    </select>
                  </div>
                  <div>
                    <label className={labelClass}>Price ($)</label>
                    <input
                      type="number"
                      step="0.01"
                      value={formData.price}
                      onChange={(e) =>
                        setFormData({ ...formData, price: e.target.value })
                      }
                      className={inputClass}
                      disabled={isSubmitting}
                    />
                  </div>
                  <div>
                    <label className={labelClass}>Price 2 ($)</label>
                    <input
                      type="number"
                      step="0.01"
                      value={formData.price2}
                      onChange={(e) =>
                        setFormData({ ...formData, price2: e.target.value })
                      }
                      className={inputClass}
                      disabled={isSubmitting}
                    />
                  </div>
                </div>

                <div className="flex flex-wrap gap-3 pt-1">
                  <label className="flex-1 min-w-[130px] flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50/70 hover:bg-slate-50 cursor-pointer transition-colors">
                    <input
                      type="checkbox"
                      checked={formData.admin}
                      onChange={(e) =>
                        setFormData({ ...formData, admin: e.target.checked })
                      }
                      className="w-4 h-4 rounded border-slate-300 text-brand-gold focus:ring-brand-gold"
                      disabled={isSubmitting}
                    />
                    <span className="text-xs font-bold text-slate-700">
                      Admin Only
                    </span>
                  </label>

                  <label className="flex-1 min-w-[130px] flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50/70 hover:bg-slate-50 cursor-pointer transition-colors">
                    <input
                      type="checkbox"
                      checked={formData.offWeb}
                      onChange={(e) =>
                        setFormData({ ...formData, offWeb: e.target.checked })
                      }
                      className="w-4 h-4 rounded border-slate-300 text-brand-gold focus:ring-brand-gold"
                      disabled={isSubmitting}
                    />
                    <span className="text-xs font-bold text-slate-700">
                      Off Web
                    </span>
                  </label>
                </div>
              </div>

              {/* Card: Physical Specs (Weight & Dimensions) */}
              <div className="bg-white border border-slate-200/80 rounded-2xl p-5 shadow-xs space-y-4">
                <h4 className="text-xs font-black uppercase tracking-widest text-slate-800 flex items-center gap-2 pb-3 border-b border-slate-100">
                  <Ruler size={14} className="text-brand-gold" />
                  Physical Specifications
                </h4>

                <div>
                  <label className={labelClass}>Weight (lb / oz)</label>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="flex items-center border border-slate-200 rounded-xl focus-within:border-brand-gold focus-within:ring-2 focus-within:ring-brand-gold/20 bg-slate-50 focus-within:bg-white transition-all overflow-hidden">
                      <input
                        type="number"
                        min="0"
                        step="1"
                        value={lbs === 0 && oz === 0 && !formData.weight ? '' : lbs}
                        onChange={(e) => handleWeightChange('lbs', e.target.value)}
                        className="w-full bg-transparent px-3 py-2.5 text-sm font-bold text-slate-900 outline-none text-center"
                        placeholder="0"
                        disabled={isSubmitting}
                      />
                      <span className="text-xs font-black text-slate-400 pr-3 select-none">
                        lb
                      </span>
                    </div>
                    <div className="flex items-center border border-slate-200 rounded-xl focus-within:border-brand-gold focus-within:ring-2 focus-within:ring-brand-gold/20 bg-slate-50 focus-within:bg-white transition-all overflow-hidden">
                      <input
                        type="number"
                        step="0.01"
                        value={oz === 0 && lbs === 0 && !formData.weight ? '' : oz}
                        onChange={(e) => handleWeightChange('oz', e.target.value)}
                        className="w-full bg-transparent px-3 py-2.5 text-sm font-bold text-slate-900 outline-none text-center"
                        placeholder="0"
                        disabled={isSubmitting}
                      />
                      <span className="text-xs font-black text-slate-400 pr-3 select-none">
                        oz
                      </span>
                    </div>
                  </div>
                </div>

                <div>
                  <label className={labelClass}>
                    Dimensions — L × W × H (in)
                  </label>
                  <div className="grid grid-cols-3 gap-2.5">
                    {[
                      { key: 'length', tag: 'L' },
                      { key: 'width', tag: 'W' },
                      { key: 'height', tag: 'H' },
                    ].map(({ key, tag }) => (
                      <div
                        key={key}
                        className="flex items-center border border-slate-200 rounded-xl focus-within:border-brand-gold focus-within:ring-2 focus-within:ring-brand-gold/20 bg-slate-50 focus-within:bg-white transition-all overflow-hidden"
                      >
                        <span className="text-[10px] font-black text-slate-400 pl-2.5 select-none">
                          {tag}
                        </span>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={formData[key]}
                          onChange={(e) =>
                            setFormData({ ...formData, [key]: e.target.value })
                          }
                          className="w-full min-w-0 bg-transparent px-1.5 py-2.5 text-sm font-bold text-slate-900 outline-none text-center"
                          placeholder="0"
                          disabled={isSubmitting}
                        />
                        <span className="text-[10px] font-bold text-slate-400 pr-2.5 select-none">
                          in
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Card: Thresholds & Live Stock */}
              <div className="bg-white border border-slate-200/80 rounded-2xl p-5 shadow-xs space-y-4">
                <h4 className="text-xs font-black uppercase tracking-widest text-slate-800 flex items-center gap-2 pb-3 border-b border-slate-100">
                  <Package size={14} className="text-brand-gold" />
                  Thresholds &amp; Stock
                </h4>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div>
                    <label className={labelClass}>Min</label>
                    <input
                      type="number"
                      value={formData.min}
                      onChange={(e) =>
                        setFormData({ ...formData, min: e.target.value })
                      }
                      className={inputClass}
                      disabled={isSubmitting}
                    />
                  </div>
                  <div>
                    <label className={labelClass}>Max</label>
                    <input
                      type="number"
                      value={formData.max}
                      onChange={(e) =>
                        setFormData({ ...formData, max: e.target.value })
                      }
                      className={inputClass}
                      disabled={isSubmitting}
                    />
                  </div>
                  <div>
                    <label className={labelClass}>Low Pt</label>
                    <input
                      type="number"
                      value={formData.lowPoint}
                      onChange={(e) =>
                        setFormData({ ...formData, lowPoint: e.target.value })
                      }
                      className={inputClass}
                      disabled={isSubmitting}
                    />
                  </div>
                  <div>
                    <label className={labelClass}>Low Pt 2</label>
                    <input
                      type="number"
                      value={formData.lowPoint2}
                      onChange={(e) =>
                        setFormData({ ...formData, lowPoint2: e.target.value })
                      }
                      className={inputClass}
                      disabled={isSubmitting}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3.5 pt-1">
                  <div>
                    <label className={labelClass}>Available Qty</label>
                    <input
                      type="number"
                      value={formData.available}
                      onChange={(e) =>
                        setFormData({ ...formData, available: e.target.value })
                      }
                      className={`${inputClass} font-black text-slate-900`}
                      disabled={isSubmitting}
                    />
                  </div>
                  <div>
                    <label className={labelClass}>Open Orders</label>
                    <input
                      type="number"
                      value={formData.openOrders}
                      readOnly
                      className={readOnlyClass}
                    />
                  </div>
                  <div>
                    <label className={labelClass}>Qty Last Received</label>
                    <input
                      type="number"
                      value={formData.qtyLastReceived}
                      readOnly
                      className={readOnlyClass}
                    />
                  </div>
                  <div>
                    <label className={labelClass}>Date Last Received</label>
                    <input
                      type="date"
                      value={formData.dateLastReceived}
                      readOnly
                      className={readOnlyClass}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Card: Visual Documentation (S3 Image Preview / Upload) */}
          <div className="bg-white border border-slate-200/80 rounded-2xl p-5 shadow-xs">
            <div className="flex flex-wrap justify-between items-center gap-2 pb-3 mb-4 border-b border-slate-100">
              <h4 className="text-xs font-black uppercase tracking-widest text-slate-800 flex items-center gap-2">
                <ImageIcon size={14} className="text-brand-gold" />
                Visual Documentation
              </h4>
              {formData.productImage && (
                <button
                  type="button"
                  onClick={removeImage}
                  className="text-[10px] font-black text-rose-600 uppercase tracking-widest hover:bg-rose-100 bg-rose-50 border border-rose-200/70 px-2.5 py-1 rounded-lg transition-colors cursor-pointer"
                >
                  Remove Image
                </button>
              )}
            </div>

            {formData.productImage ? (
              <div className="w-full max-w-sm border border-slate-200 rounded-2xl overflow-hidden shadow-xs relative min-h-44 bg-slate-50 flex items-center justify-center">
                {isImageLoading && (
                  <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-white/85 backdrop-blur-sm">
                    <Loader2
                      className="animate-spin text-brand-gold mb-2"
                      size={24}
                    />
                    <span className="text-[10px] font-black text-slate-500 uppercase tracking-widest">
                      Resolving Asset...
                    </span>
                  </div>
                )}

                <img
                  src={formData.productImage}
                  alt="Product"
                  className={`w-full h-auto object-cover transition-opacity duration-300 ${isImageLoading ? 'opacity-0' : 'opacity-100'
                    }`}
                  onLoad={() => setIsImageLoading(false)}
                  onError={() => setIsImageLoading(false)}
                />
              </div>
            ) : (
              <label
                className={`flex flex-col items-center justify-center w-full max-w-md h-40 border-2 border-slate-200 border-dashed rounded-2xl cursor-pointer bg-slate-50/60 hover:bg-amber-50/30 hover:border-brand-gold/60 transition-colors ${isUploadingImage ? 'opacity-50 cursor-not-allowed' : ''
                  }`}
              >
                <div className="flex flex-col items-center justify-center px-4 text-center">
                  {isUploadingImage ? (
                    <>
                      <Loader2
                        className="animate-spin text-brand-gold mb-2"
                        size={26}
                      />
                      <p className="text-xs font-bold text-slate-600">
                        Uploading to Secure Storage...
                      </p>
                    </>
                  ) : (
                    <>
                      <UploadCloud className="text-slate-400 mb-2" size={30} />
                      <p className="mb-0.5 text-sm text-slate-700 font-bold">
                        Click to upload product image
                      </p>
                      <p className="text-[11px] text-slate-400 font-medium">
                        PNG, JPG, or WEBP • AWS S3 (Max 5MB)
                      </p>
                    </>
                  )}
                </div>
                <input
                  type="file"
                  className="hidden"
                  accept="image/png, image/jpeg, image/webp"
                  onChange={handleImageUpload}
                  disabled={isUploadingImage}
                />
              </label>
            )}
          </div>
        </div>

        {/* FOOTER */}
        <div className="shrink-0 flex items-center justify-end gap-3 px-6 sm:px-8 py-4 border-t border-slate-200/80 bg-white">
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onClose}
            className="px-6 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-black text-xs uppercase tracking-widest rounded-xl transition-colors disabled:opacity-50 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isSubmitting || isUploadingImage}
            className="flex justify-center items-center min-w-[160px] px-7 py-2.5 bg-slate-900 hover:bg-slate-800 text-brand-gold font-black text-xs uppercase tracking-widest rounded-xl shadow-md transition-all active:scale-95 disabled:opacity-60 cursor-pointer"
          >
            {isSubmitting ? (
              <Loader2 size={16} className="animate-spin" />
            ) : isEditMode ? (
              'Save Changes'
            ) : (
              'Create Item'
            )}
          </button>
        </div>
      </motion.form>
    </div>
  );

  return createPortal(modalContent, document.body);
}
