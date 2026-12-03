// Derived from the synthetic schema-v16 inventory. Changes require a payload-schema review.
export const entitySchemas = {
  "organizations": {
    "columns": {
      "id": {
        "type": "INTEGER",
        "nullable": false
      },
      "name": {
        "type": "TEXT",
        "nullable": false
      },
      "address": {
        "type": "TEXT",
        "nullable": false
      },
      "street": {
        "type": "TEXT",
        "nullable": false
      },
      "postal_code": {
        "type": "TEXT",
        "nullable": false
      },
      "city": {
        "type": "TEXT",
        "nullable": false
      },
      "recipient_name": {
        "type": "TEXT",
        "nullable": false
      },
      "recipient_street": {
        "type": "TEXT",
        "nullable": false
      },
      "recipient_postal_code": {
        "type": "TEXT",
        "nullable": false
      },
      "recipient_city": {
        "type": "TEXT",
        "nullable": false
      },
      "recipient_email": {
        "type": "TEXT",
        "nullable": false
      },
      "issuer_first_name": {
        "type": "TEXT",
        "nullable": false
      },
      "issuer_last_name": {
        "type": "TEXT",
        "nullable": false
      },
      "email": {
        "type": "TEXT",
        "nullable": false
      },
      "phone": {
        "type": "TEXT",
        "nullable": true
      },
      "iban": {
        "type": "TEXT",
        "nullable": false
      },
      "bic": {
        "type": "TEXT",
        "nullable": true
      },
      "account_holder": {
        "type": "TEXT",
        "nullable": false
      },
      "bank_name": {
        "type": "TEXT",
        "nullable": true
      },
      "tax_number": {
        "type": "TEXT",
        "nullable": true
      },
      "vat_id": {
        "type": "TEXT",
        "nullable": true
      },
      "additional_tax_info": {
        "type": "TEXT",
        "nullable": true
      },
      "logo_path": {
        "type": "TEXT",
        "nullable": true
      },
      "logo_data": {
        "type": "BLOB",
        "nullable": true
      },
      "logo_media_type": {
        "type": "TEXT",
        "nullable": true
      },
      "logo_enabled": {
        "type": "INTEGER",
        "nullable": false
      },
      "invoice_number_prefix": {
        "type": "TEXT",
        "nullable": false
      },
      "next_invoice_number": {
        "type": "INTEGER",
        "nullable": false
      },
      "payment_due_days": {
        "type": "INTEGER",
        "nullable": false
      },
      "invoice_text": {
        "type": "TEXT",
        "nullable": false
      },
      "payment_notice": {
        "type": "TEXT",
        "nullable": false
      },
      "standard_service_description": {
        "type": "TEXT",
        "nullable": false
      },
      "invoice_footer": {
        "type": "TEXT",
        "nullable": false
      },
      "created_at": {
        "type": "TEXT",
        "nullable": false
      },
      "updated_at": {
        "type": "TEXT",
        "nullable": false
      },
      "profile_name": {
        "type": "TEXT",
        "nullable": false
      },
      "tax_id": {
        "type": "TEXT",
        "nullable": true
      },
      "recipient_salutation": {
        "type": "TEXT",
        "nullable": false
      },
      "recipient_contact_name": {
        "type": "TEXT",
        "nullable": false
      },
      "signature_json": {
        "type": "TEXT",
        "nullable": true
      },
      "is_archived": {
        "type": "INTEGER",
        "nullable": false
      }
    },
    "references": {}
  },
  "activity_types": {
    "columns": {
      "id": {
        "type": "INTEGER",
        "nullable": false
      },
      "organization_id": {
        "type": "INTEGER",
        "nullable": false
      },
      "name": {
        "type": "TEXT",
        "nullable": false
      },
      "hourly_rate_cents": {
        "type": "INTEGER",
        "nullable": false
      },
      "is_active": {
        "type": "INTEGER",
        "nullable": false
      }
    },
    "references": {
      "organization_id": "organizations"
    }
  },
  "weekly_plan": {
    "columns": {
      "id": {
        "type": "INTEGER",
        "nullable": false
      },
      "organization_id": {
        "type": "INTEGER",
        "nullable": false
      },
      "weekday": {
        "type": "INTEGER",
        "nullable": false
      },
      "activity_type_id": {
        "type": "INTEGER",
        "nullable": false
      },
      "hours": {
        "type": "REAL",
        "nullable": false
      },
      "is_active": {
        "type": "INTEGER",
        "nullable": false
      },
      "repeat_weeks": {
        "type": "INTEGER",
        "nullable": false
      },
      "start_date": {
        "type": "TEXT",
        "nullable": true
      }
    },
    "references": {
      "activity_type_id": "activity_types",
      "organization_id": "organizations"
    }
  },
  "trainings": {
    "columns": {
      "id": {
        "type": "INTEGER",
        "nullable": false
      },
      "organization_id": {
        "type": "INTEGER",
        "nullable": false
      },
      "training_date": {
        "type": "TEXT",
        "nullable": false
      },
      "activity_type_id": {
        "type": "INTEGER",
        "nullable": false
      },
      "hours": {
        "type": "REAL",
        "nullable": true
      },
      "status": {
        "type": "TEXT",
        "nullable": false
      },
      "note": {
        "type": "TEXT",
        "nullable": true
      },
      "unit_rate_cents": {
        "type": "INTEGER",
        "nullable": false
      },
      "weekly_plan_generated": {
        "type": "INTEGER",
        "nullable": false
      },
      "weekly_plan_id": {
        "type": "INTEGER",
        "nullable": true
      },
      "weekly_plan_date": {
        "type": "TEXT",
        "nullable": true
      },
      "manually_modified": {
        "type": "INTEGER",
        "nullable": true
      }
    },
    "references": {
      "weekly_plan_id": "weekly_plan",
      "activity_type_id": "activity_types",
      "organization_id": "organizations"
    }
  },
  "invoices": {
    "columns": {
      "id": {
        "type": "INTEGER",
        "nullable": false
      },
      "organization_id": {
        "type": "INTEGER",
        "nullable": false
      },
      "year": {
        "type": "INTEGER",
        "nullable": false
      },
      "month": {
        "type": "INTEGER",
        "nullable": false
      },
      "is_preview": {
        "type": "INTEGER",
        "nullable": false
      },
      "invoice_date": {
        "type": "TEXT",
        "nullable": false
      },
      "invoice_number": {
        "type": "TEXT",
        "nullable": true
      },
      "total_amount_cents": {
        "type": "INTEGER",
        "nullable": false
      },
      "pdf_path": {
        "type": "TEXT",
        "nullable": true
      },
      "invoice_snapshot_json": {
        "type": "TEXT",
        "nullable": true
      },
      "logo_snapshot": {
        "type": "BLOB",
        "nullable": true
      },
      "logo_media_type": {
        "type": "TEXT",
        "nullable": true
      },
      "created_at": {
        "type": "TEXT",
        "nullable": false
      }
    },
    "references": {
      "organization_id": "organizations"
    }
  },
  "invoice_items": {
    "columns": {
      "id": {
        "type": "INTEGER",
        "nullable": false
      },
      "organization_id": {
        "type": "INTEGER",
        "nullable": false
      },
      "invoice_id": {
        "type": "INTEGER",
        "nullable": false
      },
      "training_id": {
        "type": "INTEGER",
        "nullable": true
      },
      "description": {
        "type": "TEXT",
        "nullable": false
      },
      "training_date": {
        "type": "TEXT",
        "nullable": false
      },
      "hours": {
        "type": "REAL",
        "nullable": true
      },
      "unit_rate_cents": {
        "type": "INTEGER",
        "nullable": false
      },
      "amount_cents": {
        "type": "INTEGER",
        "nullable": false
      }
    },
    "references": {
      "training_id": "trainings",
      "invoice_id": "invoices",
      "organization_id": "organizations"
    }
  },
  "weekly_plan_months": {
    "columns": {
      "organization_id": {
        "type": "INTEGER",
        "nullable": false
      },
      "month_start": {
        "type": "TEXT",
        "nullable": false
      }
    },
    "references": {
      "organization_id": "organizations"
    }
  },
  "invoice_counters": {
    "columns": {
      "organization_id": {
        "type": "INTEGER",
        "nullable": false
      },
      "year": {
        "type": "INTEGER",
        "nullable": false
      },
      "next_number": {
        "type": "INTEGER",
        "nullable": false
      },
      "minimum_number": {
        "type": "INTEGER",
        "nullable": false
      },
      "start_number": {
        "type": "INTEGER",
        "nullable": false
      }
    },
    "references": {
      "organization_id": "organizations"
    }
  },
  "invoice_number_retired": {
    "columns": {
      "organization_id": {
        "type": "INTEGER",
        "nullable": false
      },
      "year": {
        "type": "INTEGER",
        "nullable": false
      },
      "serial": {
        "type": "INTEGER",
        "nullable": false
      }
    },
    "references": {
      "organization_id": "organizations"
    }
  },
  "invoice_number_legacy_floors": {
    "columns": {
      "organization_id": {
        "type": "INTEGER",
        "nullable": false
      },
      "minimum_number": {
        "type": "INTEGER",
        "nullable": false
      }
    },
    "references": {
      "organization_id": "organizations"
    }
  }
};
